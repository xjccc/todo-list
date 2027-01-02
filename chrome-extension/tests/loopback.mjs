// This fixture is invoked by the Rust transport test only. It uses a freshly
// generated local package and the real worker, with a synthetic page executor.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

const folder = process.argv[2];
const read = file => readFileSync(join(folder, file), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const config = JSON.parse(read("connection.json"));
const origin = "chrome-extension://" + config.id;
const noop = {addListener() {}};
const visits = [];
const context = {
  crypto, TextEncoder, TextDecoder, atob, AbortController, AbortSignal, clearTimeout,
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  chrome: {
    runtime: {id:config.id, getManifest:()=>manifest, getURL:file=>origin+"/"+file, onInstalled:noop, onStartup:noop},
    alarms: {onAlarm:noop},
    storage:{local:{
      async setAccessLevel() {},
      async get() {return {desktopProfileId:"a".repeat(32)};},
    }},
  },
  importScripts(file) {assert.equal(file, "browser-task.js");},
  async fetch(url, options) {
    if (url === origin + "/connection.json") return {json:async()=>config};
    assert.equal(url,"http://127.0.0.1:" + config.port + "/browser/v1");
    return fetch(url,{...options,headers:{Origin:origin}});
  },
  async runBrowserTask(job, signal, report, verify) {
    report("正在核对写入", "dispatching");
    await verify();
    assert(!signal.aborted);
    visits.push(job);
    return {status:"ok",output:"模拟回读 · " + job.text};
  },
};
runInNewContext(read("connection.js"),context);
await context.poll();
assert.equal(visits.length, 1);
assert.equal(visits[0].text, "草稿");
assert.equal(visits[0].action, "fill");
