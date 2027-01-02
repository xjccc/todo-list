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
