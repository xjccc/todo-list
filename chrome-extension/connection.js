// Only the desktop-generated Chrome package includes the background runner.
// Other packages keep their presence-only heartbeat and manual prefill.
const alarm = "desktop-presence";
const managedChrome = chrome.runtime.getManifest().optional_host_permissions?.includes("https://*/*") === true;
if (managedChrome) importScripts("browser-task.js");

const encode = value => new TextEncoder().encode(value);
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
const token = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const post = {
  method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
};

async function pairing() {
  const config = await fetch(chrome.runtime.getURL("connection.json")).then(r => r.json());
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) return;
  if (managedChrome && config.id !== chrome.runtime.id) return;
  const secret = Uint8Array.from(atob(config.secret), c => c.charCodeAt(0));
  if (secret.length !== 32) return;
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return { key, url: "http://127.0.0.1:" + config.port, version: chrome.runtime.getManifest().version };
}

async function report() {
  const pair = await pairing();
  if (!pair) return;
  const path = "/presence/" + pair.version + "/" + Date.now();
  const signed = await crypto.subtle.sign("HMAC", pair.key, encode(path));
  await fetch(pair.url + path + "/" + hex(new Uint8Array(signed)), { ...post, signal: AbortSignal.timeout(2500) });
}

async function openChannel() {
  const pair = await pairing();
  if (!pair) throw Error("无效的配对信息");
  const storage = chrome.storage.local;
  await storage.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"});
  let { desktopProfileId: profile } = await storage.get("desktopProfileId");
  if (profile === undefined) {
    profile = hex(crypto.getRandomValues(new Uint8Array(16)));
    await storage.set({ desktopProfileId: profile });
  }
  if (!token(profile)) throw Error("无效的配对标识");
  async function derive(label, usage) {
    const bits = await crypto.subtle.sign("HMAC", pair.key, encode(label));
    return crypto.subtle.importKey("raw", bits, "AES-GCM", false, [usage]);
  }
  const sender = await derive("todo-browser-request-v1", "encrypt");
  const receiver = await derive("todo-browser-response-v1", "decrypt");
  return async message => {
    const timestamp = Date.now();
    const packet = { timestamp, profile, version: pair.version, message };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, sender, encode(JSON.stringify(packet)));
    const body = new Uint8Array(iv.length + encrypted.byteLength);
    body.set(iv);
    body.set(new Uint8Array(encrypted), iv.length);
    const response = await fetch(pair.url + "/browser/v1", { ...post, body, signal: AbortSignal.timeout(2500) });
    const length = Number(response.headers.get("content-length"));
    if (response.status !== 200 || !Number.isInteger(length) || length < 28 || length > 65536)
      throw Error("无效的任务回执");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (length !== bytes.length || Math.abs(Date.now() - timestamp) > 5000) throw Error("任务回执已过期");
    // Every reply is authenticated against this exact request's random nonce.
    const plain = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: iv,
    }, receiver, bytes.subarray(12));
    return JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(plain));
  };
}

async function perform(exchange, id, job) {
  const controller = new AbortController();
  let detail = "核对 Chrome 任务", phase = "running", timer, ended = false;
  function reportProgress(message, nextPhase) {
    phase = nextPhase;
    if (typeof message === "string" && message.length <= 128) detail = message;
  }
  // Check again on demand immediately before navigation and DOM writes.
  // The runner rechecks its local tab guards after each network round trip.
  // Serialize heartbeats with dispatch checks. A slow earlier heartbeat must
  // never overwrite a later pause or acknowledge a different phase.
  let checking = Promise.resolve();
  function verify() {
    const progress = {kind: "progress", id, message: detail, phase};
    checking = checking.then(async () => {
      if (controller.signal.aborted || ended) return;
      try {
        const reply = await exchange(progress);
        if (!ended && reply.state !== "continue") controller.abort();
      } catch {
        if (!ended) controller.abort();
      }
    });
    return checking;
  }
  async function check() {
    await verify();
    if (!ended && !controller.signal.aborted) timer = setTimeout(check, 1000);
  }
  // Check cancellation before opening any tab. Never re-run a job on a
  // missing receipt, including after a service worker restart.
  await check();
  if (controller.signal.aborted) return;
  let receipt;
  try {
    receipt = await globalThis.runBrowserTask({ ...job, id }, controller.signal, reportProgress, verify);
  } catch {
    receipt = null;
  } finally {
    ended = true;
    clearTimeout(timer);
  }
  if (controller.signal.aborted) return;
  if (!["ok", "blocked", "unknown"].includes(receipt?.status) || typeof receipt.output !== "string"
      || Array.from(receipt.output).length > 4000)
    receipt = { status: "unknown", output: "浏览器回执不完整，请核对页面结果" };
  await exchange({ kind: "finish", id, status: receipt.status, output: receipt.output });
}

let active = false;
let wake;
let burstUntil = 0;
async function poll() {
  if (active) return;
  active = true;
  clearTimeout(wake);
  try {
    const exchange = await openChannel();
    const response = await exchange({ kind: "poll" });
    if (response.state === "start" && token(response.id) && token(response.job?.run)) {
      await perform(exchange, response.id, response.job);
      burstUntil = Date.now() + 60000;
    }
    // Most follow-up actions are approved shortly after a step. After that
    // leave wakeups to chrome.alarms, including when the desktop is closed.
    if (Date.now() < burstUntil) wake = setTimeout(poll, 2000);
  } catch {
    // A disconnected or unverified desktop cannot issue browser work.
  } finally { active = false; }
}

function pulse() {
  if (managedChrome) void poll();
  else void report().catch(() => {});
}
function start() {
  chrome.alarms.create(alarm, { periodInMinutes: managedChrome ? 0.5 : 1 });
  burstUntil = Date.now() + 60000;
  pulse();
}
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(event => { if (event.name === alarm) pulse(); });

// Opening the extension popup can wake the worker immediately after a long
// idle period. The runner, not this listener, handles popup commands.
if (managedChrome) chrome.runtime.onMessage?.addListener((msg, sender) => {
  if (sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("popup.html") &&
      msg?.channel === "website" && msg.type === "status" && Date.now() >= burstUntil) {
    burstUntil = Date.now() + 15000;
    pulse();
  }
});

// A reference is a separate, user-initiated transfer. Do not use poll() as
// a connectivity probe here: polling can consume another approved task.
if (managedChrome) chrome.runtime.onMessage?.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")
      || sender.tab?.incognito || msg?.channel !== "reference") return;
  async function deliver() {
    const {origin,text} = msg;
    if (typeof origin !== "string" || !origin.startsWith("https://") || new URL(origin).origin !== origin
        || typeof text !== "string" || !text.trim() || Array.from(text).length > 4000) return false;
    const { websiteModes } = await chrome.storage.local.get("websiteModes");
    if (websiteModes?.[origin] === "deny") return false;
    const exchange = await openChannel();
    return (await exchange({kind:"reference",origin,text})).state === "received";
  }
  void deliver().then(respond, () => respond(false));
  return true;
});
