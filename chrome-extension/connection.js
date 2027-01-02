// Only desktop-generated packages contain connection.json. No tab or form data
// is used here. An offline desktop must never interfere with manual prefill.
const alarm = "desktop-presence";

async function report() {
  const config = await fetch(chrome.runtime.getURL("connection.json")).then(r => r.json());
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) return;
  const secret = Uint8Array.from(atob(config.secret), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const path = "/presence/" + chrome.runtime.getManifest().version + "/" + Date.now();
  const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(path));
  const proof = Array.from(new Uint8Array(signed), n => n.toString(16).padStart(2, "0")).join("");
  await fetch("http://127.0.0.1:" + config.port + path + "/" + proof, {
    method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    cache: "no-store", signal: AbortSignal.timeout(2500),
  });
}

function pulse() {
  void report().catch(() => {}); // The desktop app can be closed or disconnected.
}
function start() {
  chrome.alarms.create(alarm, { periodInMinutes: 1 });
  pulse();
}
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(event => { if (event.name === alarm) pulse(); });
