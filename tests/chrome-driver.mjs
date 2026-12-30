import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script, runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src-tauri/src/browser/chrome_driver.js", import.meta.url), "utf8");
const driver = new Script(source + "\nrun()");
const url = "https://test-tenant.feishu.cn/wiki/Example_42";
const other = "https://other.invalid/";
const open = { op: "open", url, allowOpen: true };
const tab = "770/100/101";
const code = '(() => { record(); return JSON.stringify({ title: "模拟表格" }); })()';
const read = { op: "read", url, tab, code };
const write = { ...read, op: "write" };

// Only the JXA and Chrome boundaries are simulated. The actual driver runs
// once per request and the renderer evaluates its URL guard in a separate VM.
function browser(options = {}) {
  const { pid = 770, count = 1, windows = [[url]] } = options;
  const events = [];
  const connections = [];
  const stages = [];
  const queries = { windows: 0, single: 0 };
  function runningApp({
    processIdentifier = pid, terminated = false, activationPolicy = 0,
    bundleIdentifier = "com.google.Chrome", instance = processIdentifier,
  } = {}) {
    return {
      bundleIdentifier, instance,
      valueForKey(key) {
        const value = { processIdentifier, activationPolicy, terminated }[key];
        if (key === "terminated" && typeof value === "boolean") return { stringValue: value ? "1" : "0" };
        if (typeof value === "number" || value instanceof Number) return { stringValue: String(value) };
        return value;
      },
      isEqual: app => app.instance === instance,
    };
  }
  const defaults = Array.from({ length: count }, (_, i) => ({ processIdentifier: pid + i }));
  const records = (options.records ?? defaults).map(runningApp);
  const apps = { count: String(records.length), records };
  function makeTab(id, address) {
    return {
      id: () => id,
      get address() { return address; },
      url() {
        queries.single++;
        return address;
      },
      execute({ javascript }) {
        events.push("execute " + id);
        if (options.denied) throw Object.assign(new Error("private data"), { number: options.denied });
        const value = runInNewContext(javascript, {
          location: { href: options.rendererURL ?? address },
          record: () => events.push("page " + id),
        });
        if (options.loseReceipt) throw new Error("private data");
        if (options.navigateAfter) address = other;
        return value;
      },
    };
  }
  const chromeWindows = windows.map((addresses, index) => {
    const id = (index + 1) * 100;
    const items = addresses.map((address, i) => makeTab(id + i + 1, address));
    const tabs = () => items;
    tabs.url = () => {
      queries.windows++;
      if (options.queryError) throw Object.assign(new Error("private data"), { number: options.queryError });
      return options.urls?.(queries.windows) ?? items.map(item => item.address);
    };
    tabs.push = ({ url }) => {
      events.push("open " + id);
      for (let n = 0; n < (options.newTabs ?? 1); n++) items.push(makeTab(id + items.length + 1, url));
    };
    return {
      activeTab: () => items[options.activeTab ?? 0],
      id: () => id,
      mode: () => options.incognito === index || (options.privateAfter && queries.windows > 0) ? "incognito" : "normal",
      tabs,
    };
  });
  function send(request) {
    const stdin = typeof request === "string" ? request : JSON.stringify(request);
    const output = driver.runInNewContext({
      Application: id => {
        connections.push(id);
        assert.equal(id, pid);
        return { windows: () => chromeWindows, Tab: properties => properties };
      },
      delay: () => events.push("delay"),
      ObjC: { import() {}, unwrap: value => value === apps ? apps.records : value },
      $: Object.assign(text => ({ dataUsingEncoding: () => text }), {
        NSUTF8StringEncoding: 4,
        NSWorkspace: { sharedWorkspace: { frontmostApplication: runningApp({ processIdentifier: options.front ?? pid }) } },
        NSFileHandle: {
          fileHandleWithStandardInput: { readDataToEndOfFile: stdin },
          fileHandleWithStandardError: { writeData: line => stages.push(line.trim()) },
        },
        NSString: { alloc: { initWithDataEncoding: (data, encoding) => encoding === 4 ? data : "" } },
        NSRunningApplication: {
          runningApplicationsWithBundleIdentifier(bundle) {
            assert.equal(bundle, "com.google.Chrome");
            if (options.discoveryError) throw new Error("private data");
            if (options.afterEnumeration && queries.windows > 0) return options.afterEnumeration.map(runningApp);
            return apps;
          },
          runningApplicationWithProcessIdentifier(id) {
            assert.equal(id, pid);
            return runningApp(options.current);
          },
        },
      }),
    });
    assert.doesNotMatch(output, /private data/);
    return JSON.parse(output);
  }
  return { send, events, connections, stages, queries };
}

function rejected(request, options, expected = []) {
  const { send, events } = browser(options);
  const reply = send(request);
  assert.deepEqual(Object.keys(reply), ["error"], JSON.stringify({ request, options }));
  assert.match(reply.error, /\S/);
  assert.deepEqual(events, expected);
  return reply.error;
}

test("a single exact tab is reused even in a different normal window", () => {
  const { send, events } = browser({ windows: [[other], [url]] });
  const target = "770/200/201";
  assert.deepEqual(send({ ...open, allowOpen: false }), { tab: target, opened: false });
  assert.deepEqual(send({ ...read, tab: target }), { tab: target, result: JSON.stringify({ title: "模拟表格" }) });
  assert.deepEqual(events, ["execute 201", "page 201"]);
});

test("large windows use one URL query each and verify only the bound tab", () => {
  const { send, events, queries, stages } = browser({
    windows: [Array(500).fill(other), [...Array(500).fill(other), url]],
  });
  const target = "770/200/701";
  assert.equal(send({ ...read, tab: target }).tab, target);
  assert.deepEqual(queries, { windows: 2, single: 2 });
  assert.deepEqual(events, ["execute 701", "page 701"]);
  assert.deepEqual(stages, ["input", "process", "windows", "tabs", "verify", "execute", "receipt"]);
});

test("failed, incomplete and stale URL snapshots never open or execute a neighboring tab", () => {
  rejected(open, { windows: [[other]], privateAfter: true });
  rejected(open, { windows: [[other]], afterEnumeration: [] });
  for (const request of [open, read, write]) {
    for (const snapshot of [[], [other], [url], [other, url], [url, null], "unexpected"]) {
      rejected(request, { windows: [[url, other]], urls: () => snapshot });
    }
    rejected(request, { privateAfter: true });
    rejected(request, { afterEnumeration: [] });
    rejected(request, { afterEnumeration: [{}, { processIdentifier: 771 }] });
    assert.match(rejected(request, { queryError: -1743 }), /自动化/);
    assert.match(rejected(request, { queryError: -1712 }), /标签页/);
  }
});

test("a new defect tab is opened only once while its URL is pending", () => {
  const bug = "https://devops.aliyun.com/projex/project/my-p_1/bug/issue-1";
  const many = Array(300).fill(other);
  const { send, events, queries } = browser({
    windows: [many],
    urls: n => n === 2 ? [...many, "about:blank"] : undefined,
  });
  assert.deepEqual(send({ ...open, site: "yunxiao", url: bug }), { tab: "770/100/401", opened: true });
  assert.deepEqual(queries, { windows: 3, single: 1 });
  assert.deepEqual(events, ["open 100", "delay"]);
});

test("Spotlight links bind only the exact, already open HTTPS page and permit only reading", () => {
  const address = "https://www.example.org/path?q=1&lang=zh#part";
  const bind = { ...open, site: "link", url: address, allowOpen: false };
  const preview = { ...read, site: "link", url: address };
  const opts = { windows: [[address]] };
  const { send, events } = browser(opts);
  assert.deepEqual(send(bind), { tab, opened: false });
  assert.equal(send(preview).tab, tab);
  assert.deepEqual(events, ["execute 101", "page 101"]);
  for (const request of [bind, preview]) {
    for (const windows of [[[other]], [[address.split("#")[0]]], [[address.replace("q=1", "q=2")]], [[address], [address]]]) {
      rejected(request, { windows });
    }
    rejected(request, { ...opts, incognito: 0 });
    rejected(request, { ...opts, count: 2 });
  }
  rejected(preview, { ...opts, rendererURL: other }, ["execute 101"]);
  rejected({ ...preview, tab: "770/100/102" }, opts);
  rejected({ ...preview, tab: "770/200/201" }, opts);
  for (const op of ["select", "write", "grid"]) rejected({ ...preview, op }, opts);
  for (const allowOpen of [true, undefined, null]) rejected({ ...bind, allowOpen }, opts);
  rejected({ ...bind, allowOpen: true }, { windows: [[other]] });
  rejected({ ...preview, allowOpen: true }, opts);
  for (const url of ["http://www.example.org/", "https://user@www.example.org/",
    "https://www.example.org:8443/", "https://www.example.org/\n", "https://www.example.org/\\evil"]) {
    const invalid = browser({ windows: [[url]] });
    assert.ok(invalid.send({ ...bind, url }).error);
    assert.ok(invalid.send({ ...preview, url }).error);
    assert.deepEqual(invalid.connections, []);
  }
});

test("only the initial preview may create a tab and never repeats the open", () => {
  const empty = { windows: [[other]] };
  const { send, events } = browser(empty);
  const target = "770/100/102";
  assert.deepEqual(send(open), { tab: target, opened: true });
  assert.deepEqual(send(open), { tab: target, opened: false });
  assert.deepEqual(events, ["open 100"]);
  rejected({ ...open, allowOpen: false }, empty);
  for (const newTabs of [0, 2]) rejected(open, { ...empty, newTabs }, ["open 100"]);
});

test("missing, ambiguous and private browser contexts never open or execute", () => {
  for (const request of [open, read, write]) {
    for (const options of [
      { count: 0 }, { count: 2 }, { windows: [] }, { incognito: 0 },
      { windows: [[url], [other]], incognito: 1 }, { windows: [[other], [other]] },
      { windows: [[url, url]] }, { windows: [[url], [url]] },
    ]) rejected(request, options);
  }
});

test("only a unique live Chrome GUI process is used despite duplicate or inactive AppKit records", () => {
  const bug = "https://devops.aliyun.com/projex/project/my-p_1/bug/issue-1";
  const { send, events, connections } = browser({
    windows: [[bug]],
    records: [
      { processIdentifier: 111, terminated: true },
      { processIdentifier: -1 },
      { processIdentifier: 112, activationPolicy: 1 },
      { processIdentifier: 113, activationPolicy: 2 },
      {}, {},
    ],
  });
  assert.deepEqual(send({ ...open, site: "yunxiao", url: bug }), { tab, opened: false });
  assert.equal(send({ ...read, site: "yunxiao", url: bug }).tab, tab);
  assert.deepEqual(connections, [770, 770]);
  assert.deepEqual(events, ["execute 101", "page 101"]);
});

test("the driver reads the array and boxed process fields independently of native scalar types", () => {
  const { send, connections } = browser({
    records: [{ processIdentifier: Object(770), instance: 770, activationPolicy: Object(0), terminated: Object(0) }],
  });
  assert.equal(send(open).tab, tab);
  assert.match(send({ ...read, tab: "999/100/101" }).error, /变化/);
  assert.deepEqual(connections, [770]);
});

test("discovery distinguishes absent, ambiguous and unverified processes before contacting Chrome", () => {
  for (const [options, reason] of [
    [{ count: 0 }, /未找到/],
    [{ records: [{ terminated: true }] }, /未找到/],
    [{ count: 2 }, /多个/],
    [{ records: [{}, { instance: "another launch" }] }, /多个|无法核实/],
    [{ records: [{}, { processIdentifier: 0 }] }, /无法核实/],
    [{ records: [{ processIdentifier: "770" }] }, /无法核实/],
    [{ records: [{ processIdentifier: 1.5 }] }, /无法核实/],
    [{ records: [{ processIdentifier: Number.MAX_SAFE_INTEGER + 1 }] }, /无法核实/],
    [{ records: [{ processIdentifier: { stringValue: "0770" } }] }, /无法核实/],
    [{ records: [{ processIdentifier: { stringValue: "770 " } }] }, /无法核实/],
    [{ records: [{ terminated: 2 }] }, /无法核实/],
    [{ records: [{ processIdentifier: null }] }, /无法核实/],
    [{ records: [{ terminated: null }] }, /无法核实/],
    [{ records: [{ activationPolicy: null }] }, /无法核实/],
    [{ records: [{ bundleIdentifier: "com.google.Chrome.beta" }] }, /无法核实/],
    [{ current: { instance: "pid reused" } }, /无法核实/],
    [{ current: { terminated: true } }, /无法核实/],
    [{ current: { bundleIdentifier: "com.google.Chrome.beta" } }, /无法核实/],
    [{ current: { activationPolicy: 1 } }, /无法核实/],
    [{ discoveryError: true }, /无法核实/],
  ]) {
    const { send, events, connections } = browser(options);
    for (const request of [open, read, write]) {
      const reply = send(request);
      assert.match(reply.error, reason);
      assert.doesNotMatch(reply.error, /登录|JavaScript/);
    }
    assert.deepEqual(connections, []);
    assert.deepEqual(events, []);
  }
});

test("malformed requests and noncanonical links are rejected without side effects", () => {
  for (const request of [null, "malformed", {}, { ...open, code }, { ...open, tab }, { ...write, op: "retry" }]) {
    rejected(request);
  }
  for (const allowOpen of ["false", null, 0, 1]) rejected({ ...open, allowOpen }, { windows: [[other]] });
  for (const address of [
    other, url + "#a", url + "?a=1", url + "/", url + "\n", "http://t.feishu.cn/wiki/a",
    "https://user@t.feishu.cn/wiki/a", "https://t.feishu.cn.other.invalid/wiki/a",
    "https://t.feishu.cn:443/wiki/a", "https://t.feishu.cn/wiki/a%2Fb", "https://t.feishu.cn/file/a",
    "https://t.feishu.cn/sheets/a",
  ]) rejected({ ...open, url: address });
});

for (const request of [read, write]) {
  test(request.op + " requires the approved process, window, tab and exact URL", () => {
    for (const options of [
      { pid: 771 }, { windows: [[other]] }, { windows: [[other], [url]] },
      { windows: [[other, url]] }, { windows: [[url + "?extra=1"]] },
    ]) rejected(request, options);
    for (const id of [101, "101", "770/100/102", "770/200/101", undefined, "", tab + "\n"]) {
      rejected({ ...request, tab: id });
    }
    for (const code of [null, 3, [], undefined, "  "]) rejected({ ...request, code });
    rejected({ ...request, allowOpen: true }, { windows: [[other]] });
    rejected(request, { rendererURL: other }, ["execute 101"]);
  });
}

test("a write executes once, even if the receipt is lost or the page navigates", () => {
  const { send, events } = browser();
  const once = ["execute 101", "page 101"];
  assert.deepEqual(send(write), { tab, result: JSON.stringify({ title: "模拟表格" }) });
  assert.deepEqual(events, once);
  rejected(write, { loseReceipt: true }, once);
  rejected(write, { navigateAfter: true }, once);
  rejected({ ...write, code: "17" }, {}, ["execute 101"]);
});

test("permission failures identify the setting and never echo Apple event contents", () => {
  assert.match(rejected(write, { denied: -1743 }, ["execute 101"]), /自动化/);
  assert.match(rejected(write, { denied: 12 }, ["execute 101"]), /JavaScript/);
});

test("grid approval needs the selected tab and pasting needs foreground Chrome", () => {
  const grid = { ...read, op: "grid" };
  const select = { ...read, op: "select" };
  for (const job of [grid, select]) {
    rejected(job, { windows: [[url, other]], activeTab: 1 });
    rejected({ ...job, tab: "770/200/201" }, { windows: [[other], [url]], activeTab: 1 });
  }
  const background = browser({ front: 1000 });
  assert.equal(background.send(grid).tab, tab);
  rejected(select, { front: 1000 });
  rejected({ ...select, tab: "770/200/201" }, { windows: [[other], [url]] });
  assert.equal(browser().send(select).tab, tab);
  assert.equal(browser({ front: Object(770) }).send(select).tab, tab);
  rejected(select, { front: Object(771) });
});

test("defect tabs are isolated from the wiki adapter and bind every operation to the same URL and window", () => {
  const bug = "https://devops.aliyun.com/projex/project/my-p_1/bug/issue-1";
  const request = { ...read, url: bug, site: "yunxiao" };
  const opts = { windows: [[bug]] };
  const { send, events } = browser(opts);
  assert.equal(send({ ...open, url: bug, site: "yunxiao" }).tab, tab);
  assert.equal(send(request).tab, tab);
  assert.deepEqual(events, ["execute 101", "page 101"]);
  for (const address of [url, bug + "?x", bug + "#a", bug + "/..", bug + "/",
    bug.replace("aliyun.com", "aliyun.com.invalid"), bug.replace("issue-1", "x%2Fy")]) {
    rejected({ ...request, url: address }, { windows: [[address]] });
  }
  assert.deepEqual(browser({ ...opts, rendererURL: "about:blank" }).send(request),
    { tab, result: JSON.stringify({ wait: true }) });
  rejected(request, { ...opts, rendererURL: other }, ["execute 101"]);
  rejected({ ...request, site: undefined }, opts);
  rejected({ ...request, op: "grid" }, opts);
  rejected({ ...request, op: "write" }, { windows: [[bug], [bug]] });
  rejected({ ...request, op: "write" }, { windows: [[other, bug]] });
  rejected({ ...request, op: "write" }, { ...opts, rendererURL: other }, ["execute 101"]);
  rejected({ ...request, op: "write" }, { ...opts, loseReceipt: true }, ["execute 101", "page 101"]);
});
