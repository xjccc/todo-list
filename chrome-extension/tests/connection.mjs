// Exercise the exact worker with WebCrypto and synthetic browser events.
// The extension must never need tab access, website data or a real profile.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const source = readFileSync(new URL("../connection.js", import.meta.url), "utf8");
const secret = randomBytes(32).toString("base64");
function instance(port) {
  const events = {}, schedules = [], requests = [];
  const listener = name => ({addListener(fn) { events[name] = fn; }});
  const chrome = {
    runtime: {
      getURL: file => "chrome-extension://local/" + file,
      getManifest: () => ({version:"1.2.3"}),
      onInstalled: listener("install"), onStartup: listener("startup"),
    },
    alarms: {
      create: (name, config) => schedules.push([name, config.periodInMinutes]),
      onAlarm: listener("alarm"),
    },
  };
  const fetch = async (url, init) => {
    if (url === "chrome-extension://local/connection.json") return {json: async () => ({port,secret})};
    requests.push({url, init});
    throw Error("desktop offline");
  };
  const context = {chrome, crypto, TextEncoder, atob, AbortSignal, fetch};
  runInNewContext(source, context);
  return {events, schedules, requests, report:context.report};
}

test("installation, restart and one-minute alarms report only signed presence to loopback", async () => {
  const {events, schedules, requests} = instance(45234);
  assert.equal(requests.length, 0);
  events.install();
  events.startup();
  events.alarm({name:"unrelated"});
  events.alarm({name:"desktop-presence"});
  for (let i=0; i<100 && requests.length<3; i++) await delay(10);
  assert.deepEqual(schedules, [["desktop-presence",1],["desktop-presence",1]]);
  assert.equal(requests.length,3);
  for (const {url, init} of requests) {
    const target = new URL(url);
    assert.equal(target.origin,"http://127.0.0.1:45234");
    const [, path, proof] = target.pathname.match(/^(\/presence\/1\.2\.3\/\d+)\/([0-9a-f]{64})$/);
    assert.equal(proof,createHmac("sha256",Buffer.from(secret,"base64")).update(path).digest("hex"));
    assert.equal(init.method,"POST");
    assert.equal(init.body,undefined);
    assert.equal(init.credentials,"omit");
    assert.equal(init.redirect,"error");
    assert.equal(init.referrerPolicy,"no-referrer");
    assert.equal(target.search,"");
  }
});

test("invalid local configuration cannot redirect the worker", async () => {
  for (const port of [0, 80, 65536, "443@other.invalid", null]) {
    const {report, requests} = instance(port);
    await report();
    assert.equal(requests.length,0);
  }
});

// Synthetic desktop speaking the authenticated binary protocol, with no real
// profile, network, tabs or page content. Exercise actual service-worker code.
async function managed(options = {}) {
  const id = "a".repeat(32);
  const profile = {};
  const messages = [], visits = [], timers = new Map(), listeners = {};
  const key = async label => crypto.subtle.importKey("raw",
    createHmac("sha256", Buffer.from(secret, "base64")).update(label).digest(),
    "AES-GCM", false, ["encrypt", "decrypt"]);
  const request = await key("todo-browser-request-v1");
  const response = await key("todo-browser-response-v1");
  const plans = [];
  const job = {
    id: "d".repeat(32), run: "c".repeat(32), action: "fill",
    url: "https://example.org/", target: "草稿", text: "私有内容", last: true,
  };
  const on = event => ({addListener: fn => {listeners[event] = fn;}});
  const chrome = {
    storage: {local:{
      async setAccessLevel(level) { assert.equal(level.accessLevel, "TRUSTED_CONTEXTS"); },
      async get() {return {...profile};}, async set(fields) {Object.assign(profile, fields);},
    }},
    runtime: {
      id, getURL: file => "chrome-extension://" + id + "/" + file,
      getManifest: () => ({version:"1.2.0",optional_host_permissions:["https://*/*"]}),
      onInstalled:on("install"), onStartup:on("startup"),
    },
    alarms: {
      create(name, config) {plans.push([name,config.periodInMinutes]);},
      onAlarm:on("alarm"),
    },
  };
  let previous;
  const fetch = async (url, args) => {
    if (url === "chrome-extension://" + id + "/connection.json")
      return { json: async () => ({ port: 44333, secret, id: options.id ?? id }) };
    assert.equal(url,"http://127.0.0.1:44333/browser/v1");
    assert.equal(args.credentials, "omit");
    assert.equal(args.redirect, "error");
    assert.equal(args.method, "POST");
    const bytes = args.body;
    const nonce = bytes.subarray(0,12);
    const plain = await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce},request,bytes.subarray(12));
    const packet = JSON.parse(new TextDecoder().decode(plain));
    assert.equal(packet.version,"1.2.0");
    assert.equal(packet.profile, profile.desktopProfileId);
    assert.match(packet.profile, /^[\da-f]{32}$/);
    assert.ok(Math.abs(packet.timestamp - Date.now()) < 2000);
    messages.push(packet.message);
    const {kind} = packet.message;
    const answer = options.answer?.(packet.message, messages) ?? (kind === "poll"
      ? {state:"start", id: job.id, job} : {state:kind === "progress" ? "continue" : "received"});
    const iv = randomBytes(12);
    const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:nonce},
      response, new TextEncoder().encode(JSON.stringify(answer)));
    let frame = Buffer.concat([iv, Buffer.from(ciphertext)]);
    if (options.corrupt === kind) frame[13] ^= 1;
    if (options.replay && previous) frame = previous;
    previous = frame;
    return { status:200, headers:{get:()=>String(frame.length)}, arrayBuffer:async()=>frame };
  };
  const context = {
    chrome, crypto, TextDecoder, TextEncoder, atob, AbortSignal, AbortController, fetch,
    setTimeout(fn,ms) {timers.set(ms,fn); return ms;}, clearTimeout(ms) {timers.delete(ms);},
    importScripts(file) {assert.equal(file,"browser-task.js");},
    async runBrowserTask(received, signal, report, verify) {
      visits.push(received);
      report("等待授权", "permission");
      if (options.run) return options.run(signal, verify, report);
      return {status:"ok",output:"测试结果"};
    },
  };
  runInNewContext(source, context);
  return {messages, visits, timers, listeners, plans, profile, poll:context.poll};
}

test("Chrome authenticates every request and receipt, pins a profile and honors an offline idle state", async () => {
  const m = await managed();
  await Promise.all([m.poll(),m.poll()]);
  assert.deepEqual(m.messages.map(x=>x.kind),["poll","progress","finish"]);
  assert.equal(m.visits.length,1);
  assert.equal(m.visits[0].id,m.messages[1].id);
  assert.equal(m.visits[0].text,"私有内容");
  assert.deepEqual(m.messages[2],{kind:"finish",id:m.visits[0].id,status:"ok",output:"测试结果"});
  const profile = m.profile.desktopProfileId;
  m.listeners.install();
  assert.deepEqual(m.plans,[["desktop-presence",0.5]]);
  for (let i=0; i<60 && !m.timers.has(2000); i++) await delay(10);
  assert.equal(m.profile.desktopProfileId,profile);
  assert.ok(m.timers.has(2000));
});

test("a wrong package, damaged frame, replayed reply or revoked permission never starts a job", async () => {
  for (const options of [
    {id:"b".repeat(32)}, {corrupt:"poll"}, {corrupt:"progress"}, {replay:true},
    {answer: msg => msg.kind === "progress" ? {state:"stop"} : undefined},
  ]) {
    const m = await managed(options);
    await m.poll();
    assert.equal(m.visits.length,0);
    assert.equal(m.messages.some(x=>x.kind==="finish"),false);
    if (options.id) assert.equal(m.messages.length,0);
  }
});

test("a desktop cancellation during a site prompt revokes the signal and never retries a write", async () => {
  const m = await managed({
    answer:(msg,all) => all.length >= 3 ? {state:"stop"} : undefined,
    run:signal=>new Promise(resolve => signal.addEventListener("abort", () => resolve({status:"blocked", output:"已停止"}))),
  });
  const running = m.poll();
  for (let i=0;i<60 && !m.visits.length;i++) await delay(10);
  assert.equal(m.visits.length,1);
  await m.timers.get(1000)();
  await running;
  assert.equal(m.messages.at(-1).message,"等待授权");
  assert.equal(m.messages.at(-1).phase,"permission");
  assert.deepEqual(m.messages.map(x=>x.kind),["poll","progress","progress"]);
  assert.equal(m.visits.length,1);
});

test("a malformed or oversized browser result is explicitly uncertain", async () => {
  for (const answer of [null, {status:"ok",output:"字".repeat(4001)}, {status:"anything",output:"x"}]) {
    const m=await managed({run:async()=>answer});
    await m.poll();
    assert.equal(m.messages.at(-1).status,"unknown");
  }
});

test("after authorization a final verification catches cancellation before a write", async () => {
  let writes = 0;
  const m = await managed({
    answer: (_,all) => all.length >= 3 ? {state:"stop"} : undefined,
    run: async (signal, verify, report) => {
      report("正在核对写入", "dispatching");
      await verify();
      if (!signal.aborted) writes++;
      return {status:"blocked",output:"已停止"};
    }
  });
  await m.poll();
  assert.equal(writes,0);
  assert.equal(m.messages.at(-1).phase,"dispatching");
  assert.equal(m.visits.length,1);
  assert.deepEqual(m.messages.map(x=>x.kind), ["poll","progress","progress"]);
});
