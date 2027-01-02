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
  const { pid = 770, count = options.instances?.length ?? 1, windows = [[url]] } = options;
  const events = [];
  let front = options.front ?? 555;
  let generation = options.generation ?? 0;
  const connections = [];
  const dispatches = [];
  const scripts = [];
  const legacyAllocations = [];
  let legacyScriptCalls = 0;
  const stages = [];
  const queries = { windows: 0, single: 0 };
  const checked = new Set();
  let observedTabs = false;
  let preparedPid;
  function runningApp({
    processIdentifier = pid, terminated = false, activationPolicy = 0,
    bundleIdentifier = options.bundle ?? "com.google.Chrome", instance = processIdentifier,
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
  const chromeId = value => options.textIds ? String(value) : value;
  function sheetAction(event) {
    events.push(event);
    options.onSheetAction?.(instances);
    if (options.loseSheetReply) throw Object.assign(Error("private data"), { number: -1712 });
  }
  function makeTab(id, address, owner) {
    let executions = 0;
    return {
      id: () => chromeId(id),
      get address() { return address; },
      url() {
        queries.single++;
        if (["verify", "receipt"].includes(options.focusAt) && options.focusAt === stages.at(-1)) front = owner;
        return address;
      },
      nativeNavigate(value) {
        events.push("set URL " + id);
        address = options.navigationURL ?? value;
        if (options.focusAt === "set") front = owner;
      },
      execute({ javascript }) {
        const action = events.length;
        const renderer = options.rendererAt?.(++executions) ?? options.rendererURL ?? address;
        events.push("execute " + id);
        if (options.denied) throw Object.assign(new Error("private data"), { number: options.denied });
        const value = runInNewContext(javascript, {
          document: {
            visibilityState: options.rendererVisibility ?? "hidden",
            hasFocus: () => options.rendererFocused ?? false,
          },
          location: {
            get href() { return renderer; },
            get protocol() { return new URL(renderer).protocol; },
            set href(next) {
              if (events[action] === "navigate " + id) events.push("navigate " + id);
              else events[action] = "navigate " + id;
              address = options.navigationURL ?? next;
              if (options.focusAt === "navigate") front = owner;
            },
          },
          record: () => events.push("page " + id),
        });
        if (value === "extension") options.onExtension?.(instances);
        if (options.loseReceipt) throw new Error("private data");
        if (options.navigateAfter) address = other;
        options.onScript?.(instances);
        front = options.frontAfterScript ?? front;
        generation = options.generationAfterScript ?? generation;
        return value;
      },
    };
  }
  function makeWindow(addresses, index, owner) {
    const id = (index + 1) * 100;
    function checkWindow(key) {
      if (options.probeCheckFailure && stages.at(-1) === "probeCheck") throw Error("private data");
      if (options.badWindow?.[index] === key) {
        throw Object.assign(new Error("private data"), { number: options.windowDenied ? -1743 : -1728 });
      }
    }
    const items = addresses.map((address, i) => makeTab(id + i + 1, address, owner));
    let active = options.activeTab ?? 0;
    let selectionReads = 0;
    const tabs = () => items;
    // Only a tab addressed by its string ID exposes the native copy command.
    tabs.byId = tabId => {
      assert.equal(typeof tabId, "string");
      const selected = items.find(item => String(item.id()) === tabId);
      assert.ok(selected);
      return {
        id: () => options.lookupId ?? selected.id(),
        url: () => options.lookupURL ?? selected.url(),
        copySelection() {
          generation++;
          sheetAction("copySelection " + [owner, id, tabId].join("/"));
        },
      };
    };
    tabs.id = () => { observedTabs = true; return items.map(tab => tab.id()); };
    tabs.url = () => {
      observedTabs = true;
      queries.windows++;
      if (options.queryError) throw Object.assign(new Error("private data"), { number: options.queryError });
      return options.urls?.(queries.windows) ?? items.map(item => item.address);
    };
    tabs.push = created => {
      const { url } = created;
      events.push("open " + id);
      // Chrome can bring its entire app forward for make-with-URL, even if
      // the original activeTabIndex is subsequently restored.
      if (url !== undefined || options.focusAt === "open") front = owner;
      for (let n = 0; n < (options.newTabs ?? 1); n++) {
        items.push(makeTab(id + items.length + 1, options.openURL ?? url ?? "chrome://newtab/", owner));
      }
      if (options.createdId) created.id = () => {
        if (options.creationError) throw Object.assign(Error("private data"), { number: options.creationError });
        return options.creationOverride ?? items.at(-1).id();
      };
      active = options.switchedTo ?? items.length - 1;
      if (options.reordered) items.reverse();
      if (options.swapNeighbors) [items[0], items[1]] = [items[1], items[0]];
    };
    return {
      activeTab: () => items[active],
      get activeTabIndex() {
        return () => options.selection?.(++selectionReads) ?? active + 1;
      },
      set activeTabIndex(value) {
        if (options.restoreError) throw Object.assign(Error("private data"), { number: options.restoreError });
        events.push("restore " + value);
        if (options.focusAt === "restore") front = owner;
        if (options.frontAfterRestore) front = options.frontAfterRestore;
        if (!options.ignoreRestore) active = value - 1;
      },
      id: () => { checkWindow("id"); return chromeId(id); },
      mode() {
        checkWindow("mode");
        return options.incognito === index || (options.privateAfter && observedTabs) ? "incognito" : "normal";
      },
      tabs,
    };
  }
  const instances = (options.instances ?? Array.from({ length: count }, () => windows))
    .map((rows, i) => rows.map((addresses, index) => makeWindow(addresses, index, pid + i)));
  // Application(pid) can alias the first instance. The native bridge must
  // address each actual PID, even when session-local IDs happen to collide.
  function directChrome(id) {
    connections.push(id);
    assert.ok(checked.has(id));
    const fault = options.faults?.[id];
    if (fault === "nil") return { isNil: () => true };
    if (fault === "init") throw Error("private data");
    function array(get, selector) {
      return {
        get get() { return get(); },
        arrayByApplyingSelector: key => selector(key),
      };
    }
    function wrapTab(tab) {
      return {
        valueForKey: key => key === "URL" ? tab.url() : tab.id(),
        // The native object may not expose this dynamically generated selector.
        get executeJavascript() { legacyScriptCalls++; return undefined; },
      };
    }
    function wrapWindow(win) {
      const items = array(() => win.tabs().map(wrapTab), key => {
        if (fault === "tabs") throw Error("private data");
        if (key === "URL") return win.tabs.url();
        assert.equal(key, "id");
        if (options.idSelectorError) throw Object.assign(Error("private data"), { number: options.idSelectorError });
        return win.tabs.id();
      });
      return {
        elementArrayWithCode(code) {
          assert.equal(code, 0x43725462);
          return items;
        },
        get tabs() {
          if (fault === "dynamic") throw Error("private data");
          return items;
        },
        valueForKey(key) {
          if (fault === key) throw Error("private data");
          return key === "activeTabIndex" ? { stringValue: String(win.activeTabIndex()) } : win[key]();
        },
        setValueForKey(value, key) { assert.equal(key, "activeTabIndex"); win.activeTabIndex = value; },
        get activeTab() {
          if (fault === "activeTab") throw Error("private data");
          return wrapTab(win.activeTab());
        },
      };
    }
    return {
      lastError: options.bridgeError
        ? {isNil: () => false, valueForKey: key => ({stringValue: String(key === "code" ? options.bridgeError : 0)})}
        : {isNil: () => true},
      get windows() {
        if (fault === "dynamic") throw Error("private data");
        return this.elementArrayWithCode(0x6377696e);
      },
      elementArrayWithCode(code) {
        assert.equal(code, 0x6377696e);
        if (fault === "windows" || fault === "denied")
          throw Object.assign(new Error("private data"), {number: fault === "denied" ? -1743 : -1728});
        if (options.windowsError) throw Object.assign(new Error("private data"), { number: options.windowsError });
        return array(() => instances[id - pid].map(wrapWindow));
      },
      classForScriptingClass(name) {
        legacyAllocations.push({ pid: id, name });
        throw Error("private data");
      },
    };
  }
  // Validate the actual Apple event wire keys independently of the driver.
  // A successful send modifies only the addressed PID/window's SB inventory.
  const tag = name => [...name].reduce((n, ch) => n * 256 + ch.charCodeAt(0), 0);
  const nil = { isNil: () => true };
  const ref = () => ({ 0: nil });
  const nullDescriptor = { descriptorType: tag("null") };
  const type = typeCodeValue => ({ typeCodeValue });
  const enumeration = enumCodeValue => ({ enumCodeValue });
  const string = stringValue => ({ descriptorType: tag("utxt"), stringValue });
  function record(descriptorType = tag("reco"), fields = new Map()) {
    return {
      descriptorType,
      fields,
      setDescriptorForKeyword: (value, key) => fields.set(key, value),
      descriptorForKeyword: key => fields.get(key) ?? nil,
      coerceToDescriptorType: target => options.coercionFails ? nil : record(target, fields),
    };
  }
  function objectId(kind, id, parent) {
    return record(tag("obj "), new Map([
      [tag("want"), type(tag(kind))], [tag("form"), enumeration(tag("ID  "))],
      [tag("seld"), string(String(id))], [tag("from"), parent],
    ]));
  }
  function selectedId(object, kind) {
    assert.equal(object.descriptorType, tag("obj "));
    assert.equal(object.fields.size, 4);
    assert.equal(object.fields.get(tag("want")).typeCodeValue, tag(kind));
    assert.equal(object.fields.get(tag("form")).enumCodeValue, tag("ID  "));
    const selector = object.fields.get(tag("seld"));
    assert.equal(selector.descriptorType, tag("utxt"));
    assert.equal(typeof selector.stringValue, "string");
    return selector.stringValue;
  }
  function targetWindow(window, target) {
    assert.ok(checked.has(target.pid));
    const id = selectedId(window, "cwin");
    assert.equal(window.fields.get(tag("from")), nullDescriptor);
    const win = instances[target.pid - pid].find(item => String(item.id()) === id);
    assert.equal(win.mode(), "normal");
    return win;
  }
  function insertionWindow(params, target) {
    assert.equal(params.size, 2);
    assert.equal(params.has(tag("prdt")), false);
    assert.equal(params.get(tag("kocl")).typeCodeValue, tag("CrTb"));
    const insertion = params.get(tag("insh"));
    assert.equal(insertion.descriptorType, tag("insl"));
    assert.equal(insertion.fields.size, 2);
    assert.equal(insertion.fields.get(tag("kpos")).enumCodeValue, tag("end "));
    return targetWindow(insertion.fields.get(tag("kobj")), target);
  }
  function scriptReply(params, target, failure) {
    assert.equal(params.size, 2);
    const direct = params.get(tag("----"));
    const id = selectedId(direct, "CrTb");
    const win = targetWindow(direct.fields.get(tag("from")), target);
    const tab = win.tabs().find(item => String(item.id()) === id);
    assert.ok(tab);
    const source = params.get(tag("JvSc"));
    assert.equal(source.descriptorType, tag("utxt"));
    assert.equal(typeof source.stringValue, "string");
    const phase = stages.at(-1);
    scripts.push({ phase, binding: [target.pid, win.id(), id].join("/") });
    if (options.scriptError) return {
      paramDescriptorForKeyword: key => key === tag("errn") ? { int32Value: options.scriptError } : nil,
    };
    if (options.scriptFailure) {
      failure[0] = { valueForKey: key => ({ stringValue: String(key === "code" ? options.scriptFailure : 0) }) };
      return nil;
    }
    const value = tab.execute({ javascript: source.stringValue });
    const fault = options.replyFaultAt === phase ? options.replyFault : null;
    if (fault === "lost") return nil;
    return {
      paramDescriptorForKeyword(key) {
        if (key !== tag("----") || fault === "missing") return nil;
        if (fault === "boolean") return { descriptorType: tag("bool"), stringValue: "ready" };
        if (fault === "empty") return string("");
        if (fault === "invalid") return string(null);
        if (fault === "throw") throw Error("private data");
        return string(value);
      },
    };
  }
  function descriptors() {
    return {
      get recordDescriptor() { return record(); },
      nullDescriptor,
      descriptorWithTypeCode: type,
      descriptorWithEnumCode: enumeration,
      descriptorWithString: string,
      descriptorWithProcessIdentifier(pid) {
        preparedPid = pid;
        return options.missingAddress ? nil : { pid };
      },
      appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(cls, action, target, ret, txn) {
        const script = cls === tag("CrSu");
        if (!script) assert.equal(cls, tag("core"));
        const setURL = action === tag("setd");
        if (!setURL) assert.equal(action, tag(script ? "ExJa" : "crel"));
        assert.equal(ret, -1);
        assert.equal(txn, 0);
        const params = new Map();
        return {
          setParamDescriptorForKeyword(value, key) {
            if (!options.dropParam || key !== tag(options.dropParam)) params.set(key, value);
          },
          paramDescriptorForKeyword: key => params.get(key) ?? nil,
          sendEventWithOptionsTimeoutError(flags, timeout, failure) {
            assert.equal(flags, 0x13);
            assert.equal(timeout, script || setURL ? 6 : 8);
            assert.equal(failure[0], nil);
            if (script) return scriptReply(params, target, failure);
            if (setURL) {
              const prop = params.get(tag("----"));
              assert.equal(prop.descriptorType, tag("obj "));
              assert.equal(prop.fields.get(tag("want")).typeCodeValue, tag("prop"));
              assert.equal(prop.fields.get(tag("form")).enumCodeValue, tag("prop"));
              assert.equal(prop.fields.get(tag("seld")).typeCodeValue, tag("URL "));
              const ref = prop.fields.get(tag("from"));
              const id = selectedId(ref, "CrTb");
              const win = targetWindow(ref.fields.get(tag("from")), target);
              const tab = win.tabs().find(t => String(t.id()) === id);
              const url = params.get(tag("data")).stringValue;
              assert.equal(url, defect);
              tab.nativeNavigate(url);
              if (options.loseSetReply) return nil;
              return { paramDescriptorForKeyword: () => nil };
            }
            const win = insertionWindow(params, target);
            dispatches.push({ pid: target.pid, window: String(win.id()) });
            if (options.sendError) throw Object.assign(Error("private data"), { number: options.sendError });
            if (options.replyError) return {
              paramDescriptorForKeyword: key => key === tag("errn") ? { int32Value: options.replyError } : nil,
            };
            const tabId = Number(win.id()) + win.tabs().length + 1;
            win.tabs.push({});
            if (options.lostReply) return nil;
            if (options.creationError) {
              failure[0] = { valueForKey: key => ({ stringValue: String(key === "code" ? options.creationError : 0) }) };
              return nil;
            }
            const parent = objectId("cwin", options.replyWindow ?? win.id(), nullDescriptor);
            const tab = objectId("CrTb", options.creationOverride ?? tabId, parent);
            return {
              paramDescriptorForKeyword: key => key === tag("----") && !options.omitResult ? tab : nil,
            };
          },
        };
      },
    };
  }
  function send(request) {
    const stdin = typeof request === "string" ? request : JSON.stringify(request);
    const output = driver.runInNewContext({
      ...(options.now && { Date: { now: options.now } }),
      Application: id => {
        connections.push(id);
        assert.ok(checked.has(id));
        return {
          activate() {
            front = id;
            sheetAction("activate " + id);
          },
          windows() {
            if (options.windowsError) throw Object.assign(new Error("private data"), { number: options.windowsError });
            const windows = instances[options.alias ? 0 : id - pid];
            if (options.repeatWindow) return [windows[0], ...windows];
            return options.reverseWindows ? windows.slice().reverse() : windows;
          },
          Tab: (properties = {}) => properties,
        };
      },
      delay() {
        events.push("delay");
        options.onDelay?.(instances);
      },
      Ref: ref,
      ObjC: { import() {}, deepUnwrap: value => value, unwrap: value => value === apps ? apps.records : value },
      $: Object.assign(text => ({ dataUsingEncoding: () => text }), {
        NSUTF8StringEncoding: 4,
        NSSelectorFromString: name => name,
        NSNumber: { numberWithInt: value => value },
        NSAppleEventDescriptor: descriptors(),
        NSPasteboard: { generalPasteboard: { get changeCount() { return generation; } } },
        SBApplication: { alloc: { initWithProcessIdentifier: directChrome } },
        NSWorkspace: { sharedWorkspace: {
          get frontmostApplication() {
            return runningApp({ processIdentifier: front,
              bundleIdentifier: checked.has(Number(front)) ? "com.google.Chrome" : "org.example.editor" });
          },
        } },
        NSFileHandle: {
          fileHandleWithStandardInput: { readDataToEndOfFile: stdin },
          fileHandleWithStandardError: { writeData: line => stages.push(line.trim()) },
        },
        NSString: { alloc: { initWithDataEncoding: (data, encoding) => encoding === 4 ? data : "" } },
        NSRunningApplication: {
          runningApplicationsWithBundleIdentifier(bundle) {
            assert.equal(bundle, options.bundle ?? "com.google.Chrome");
            if (options.discoveryError) throw new Error("private data");
            if (options.afterEnumeration && observedTabs) return options.afterEnumeration.map(runningApp);
            return apps;
          },
          runningApplicationWithProcessIdentifier(id) {
            checked.add(id);
            if (options.relaunchDuringMake && id === preparedPid) {
              return runningApp({ processIdentifier: id, instance: "replacement" });
            }
            return runningApp({ processIdentifier: id, ...options.current, ...options.currentByPid?.[id] });
          },
        },
      }),
    });
    assert.equal(legacyScriptCalls, 0);
    assert.doesNotMatch(output, /private data/);
    return JSON.parse(output);
  }
  return { send, events, connections, stages, queries, dispatches, scripts, legacyAllocations, get front() { return front; } };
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

test("background-only actions require an existing inactive tab and a hidden renderer on every call", () => {
  const hidden = { windows: [[url, other]], activeTab: 1 };
  for (const request of [{ ...open, allowOpen: false }, read, write]) {
    const job = { ...request, backgroundOnly: true };
    assert.match(rejected(job, {}), /标签页正在使用/);
    const app = browser(hidden);
    assert.equal(app.send(job).tab, tab);
    assert.deepEqual(app.events, request.op === "open" ? [] : ["execute 101", "page 101"]);
    if (job.op !== "open") {
      for (const option of [{ rendererVisibility: "visible" }, { rendererFocused: true }]) {
        assert.match(rejected(job, { ...hidden, ...option }, ["execute 101"]), /标签页正在使用/);
      }
    }
  }
  for (const operation of [open, { ...write, op: "select" }, { ...read, op: "grid" }]) {
    rejected({ ...operation, backgroundOnly: true }, hidden);
  }
  // A foreground action without this restriction keeps its existing contract.
  assert.equal(browser().send(write).tab, tab);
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

test("old direct defect opens cannot create or activate a foreground tab", () => {
  const bug = "https://devops.aliyun.com/projex/project/my-p_1/bug/issue-1";
  const b = browser({ windows: [Array(300).fill(other)], front: 555 });
  assert.match(b.send({ ...open, site: "yunxiao", url: bug }).error, /无效/);
  assert.deepEqual(b.events, []);
  assert.equal(b.front, 555);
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
  assert.deepEqual(send({ ...open, site: "yunxiao", url: bug, allowOpen: false }), { tab, opened: false });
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
  assert.equal(browser({ front: 770 }).send(select).tab, tab);
  assert.equal(browser({ front: Object(770) }).send(select).tab, tab);
  rejected(select, { front: Object(771) });
});

const sheetCode = "(() => { record(); return JSON.stringify({ok:true}); })()";
const sheetFocus = { op: "sheetFocus", url, tab, code: sheetCode };
const sheetCopy = { ...sheetFocus, op: "sheetCopy", generation: 17 };
const sheetPage = ["execute 101", "page 101"];

test("sheet focus activates only the verified Chrome PID and copy addresses its selected tab by string ID", () => {
  const target = "772/100/102";
  const ok = { tab: target, result: JSON.stringify({ ok: true }) };
  for (const textIds of [false, true]) {
    const b = browser({ pid: 772, windows: [[other, url]], activeTab: 1, textIds, generation: 17 });
    assert.deepEqual(b.send({ ...sheetFocus, tab: target }), ok);
    assert.equal(b.front, 772);
    assert.deepEqual(b.send({ ...sheetCopy, tab: target }), ok);
    assert.deepEqual(b.events, [
      "execute 102", "page 102", "activate 772",
      "execute 102", "page 102", "copySelection " + target,
    ]);
  }
  const foreground = browser({ front: 770 });
  assert.equal(foreground.send(sheetFocus).tab, tab);
  assert.deepEqual(foreground.events, sheetPage);
});

for (const [request, options, action] of [
  [sheetFocus, { front: 555 }, "activate 770"],
  [sheetCopy, { front: 770, generation: 17 }, "copySelection " + tab],
]) {
  test(request.op + " accepts only the built-in wiki request and one selected, unambiguous tab", () => {
    for (const extra of [
      { site: "feishuDocument" }, { site: "link" }, { site: "yunxiao", url: defect }, { site: null },
      { url: url.replace("/wiki/", "/docx/") }, { url: url + "?extra=1" },
      { browser: "chrome" }, { allowOpen: false }, { extra: true },
      { tab: undefined }, { tab: 101 }, { code: undefined }, { code: " " },
    ]) assert.match(rejected({ ...request, ...extra }, options), /无效/);
    for (const fault of [
      { count: 2 }, { incognito: 0 }, { windows: [[url], [other]] }, { windows: [[url, url]] },
      { windows: [[url, other]], activeTab: 1 }, { windows: [[other, url]], activeTab: 1 },
    ]) rejected(request, { ...options, ...fault });
    rejected(request, { ...options, rendererURL: other }, ["execute 101"]);
  });

  test(request.op + " requires the exact successful page receipt before any native action", () => {
    for (const expression of [
      "({ok:true})", "true", "'ready'", "JSON.stringify({ok:false})", "JSON.stringify({ok:true}, null, 2)",
      "JSON.stringify({ok:1})", "JSON.stringify({ok:true,extra:1})",
    ]) rejected({ ...request, code: "(record(), " + expression + ")" }, options, sheetPage);
    rejected(request, { ...options, loseReceipt: true }, sheetPage);
    rejected(request, { ...options, navigateAfter: true }, sheetPage);
  });

  test(request.op + " stops on a tab switch and never retries an uncertain native command", () => {
    const pair = { ...options, windows: [[url, other]] };
    // Keep the original tab alive but change which tab occupies the selected position.
    const switchTab = instances => instances[0][0].tabs().reverse();
    rejected(request, { ...pair, onScript: switchTab }, sheetPage);
    rejected(request, { ...pair, onSheetAction: switchTab }, [...sheetPage, action]);
    rejected(request, { ...options, loseSheetReply: true }, [...sheetPage, action]);
  });
}

test("only sheetCopy takes a required nonnegative safe integer pasteboard generation", () => {
  assert.match(rejected({ ...sheetFocus, generation: 0 }), /无效/);
  for (const generation of [undefined, null, false, "17", [], -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.match(rejected({ ...sheetCopy, generation }, { front: 770, generation }), /无效/);
  }
  for (const generation of [0, Number.MAX_SAFE_INTEGER]) {
    const b = browser({ front: 770, generation });
    assert.deepEqual(b.send({ ...sheetCopy, generation }), { tab, result: JSON.stringify({ ok: true }) });
    assert.deepEqual(b.events, [...sheetPage, "copySelection " + tab]);
  }
});

test("sheetCopy checks the foreground PID, resolved tab and current pasteboard immediately before copying", () => {
  rejected(sheetCopy, { front: 555, generation: 17 });
  for (const fault of [
    { frontAfterScript: 555 }, { lookupId: 102 }, { lookupURL: other },
    { generation: 16 }, { generationAfterScript: 18 },
  ]) rejected(sheetCopy, { front: 770, generation: 17, ...fault }, sheetPage);
});

test("defect tabs are isolated from the wiki adapter and bind every operation to the same URL and window", () => {
  const bug = "https://devops.aliyun.com/projex/project/my-p_1/bug/issue-1";
  const request = { ...read, url: bug, site: "yunxiao" };
  const opts = { windows: [[bug]] };
  const { send, events } = browser(opts);
  assert.equal(send({ ...open, url: bug, site: "yunxiao", allowOpen: false }).tab, tab);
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

const defect = "https://devops.aliyun.com/projex/project/acme/bug/T-3";
const initial = { ...open, site: "yunxiao", url: defect, background: true };
const firstRead = { ...read, site: "yunxiao", url: defect, probe: true };
const boundWrite = { ...write, site: "yunxiao", url: defect };
const workbench = "https://devops.aliyun.com/workbench?_userId=private";
const sameProject = "https://devops.aliyun.com/projex/project/acme/bug/T-2";

test("linked Yunxiao previews never open, restore or navigate tabs and require a hidden renderer", () => {
  const lookup = { ...initial, allowOpen: false, backgroundOnly: true };
  const preview = { ...firstRead, pinnedPreview: true, backgroundOnly: true };
  const hidden = { windows: [[defect, other]], activeTab: 1, front: 555 };
  for (const windows of [[[workbench]], [[sameProject], [workbench]]]) {
    const b = browser({ windows, front: 555 });
    assert.match(b.send(lookup).error, /相同地址.*普通窗口/);
    assert.deepEqual(b.events, []);
    assert.equal(b.front, 555);
  }
  const b = browser(hidden);
  assert.deepEqual(b.send(lookup), { tab, opened: false });
  assert.equal(b.send(preview).tab, tab);
  assert.deepEqual(b.events, ["execute 101", "execute 101", "page 101"]);
  assert.equal(b.front, 555);
  const duplicate = browser({ windows: [[defect, other], [defect]], activeTab: 1 });
  assert.equal(JSON.parse(duplicate.send(lookup).result).windows.length, 2);
  assert.equal(duplicate.send({ ...lookup, tabAnchor: tab }).tab, tab);
  assert.equal(duplicate.send(preview).tab, tab);
  for (const job of [lookup, preview, { ...boundWrite, backgroundOnly: true }]) {
    assert.match(rejected(job, { windows: [[defect, other]], activeTab: 0, front: 770 }), /标签页正在使用/);
  }
  assert.match(rejected(preview, { ...hidden, rendererVisibility: "visible" }, ["execute 101"]), /标签页正在使用/);
  rejected({ ...lookup, allowOpen: true }, { windows: [[workbench]] });
  rejected({ ...boundWrite, backgroundOnly: true }, { windows: [[other, defect]] });
});

test("a tab selected inside the same Chrome process stops the probe or invalidates the write receipt", () => {
  const opts = { windows: [[defect, other]], activeTab: 1, front: 770 };
  const takeover = { ...opts, selection: n => n <= 2 ? 2 : 1 };
  const preview = { ...firstRead, pinnedPreview: true, backgroundOnly: true };
  assert.match(rejected(preview, takeover, ["execute 101"]), /标签页正在使用/);
  const write = { ...boundWrite, backgroundOnly: true };
  assert.match(rejected(write, takeover, ["execute 101", "page 101"]), /核对.*勿重复/);
});

test("custom actions use only existing tabs and do not activate Chrome or select a tab", () => {
  for (const target of [
    { url },
    { site: "feishuDocument", url: url.replace("/wiki/", "/docx/") },
    { site: "yunxiao", url: defect },
    { site: "yunxiao", url: defect.replace("/bug/", "/task/") },
    { site: "yunxiao", url: defect.replace("/bug/", "/req/") },
  ]) {
    const lookup = { ...open, ...target, allowOpen: false };
    const stopped = browser({ count: 0 });
    assert.match(stopped.send(lookup).error, /未找到.*Chrome/);
    assert.deepEqual(stopped.connections, []);
    assert.deepEqual(stopped.events, []);
    assert.match(rejected(lookup, { windows: [[other]] }), /相同地址.*普通窗口.*继续/);
    assert.match(rejected(lookup, { windows: [[target.url, target.url]] }), /多个相同链接.*只保留一个/);
    assert.match(rejected({ ...lookup, allowOpen: undefined }, { windows: [[other]] }), /无效/);
    assert.match(rejected(lookup, { windows: [[target.url]], focusAt: "verify" }), /前台/);
    const b = browser({ windows: [[target.url, other]], activeTab: 1, front: 555 });
    assert.deepEqual(b.send(lookup), { tab, opened: false });
    for (const command of [read, write]) assert.equal(b.send({ ...command, ...target }).tab, tab);
    assert.equal(b.front, 555);
    assert.deepEqual(b.events, ["execute 101", "page 101", "execute 101", "page 101"]);
  }
});

test("requirements are limited to manual editing of the existing exact tab", () => {
  const url = defect.replace("/bug/", "/req/");
  const opts = { windows:[[url]] };
  const openExisting = { ...open, site:"yunxiao", url, allowOpen:false };
  assert.deepEqual(browser(opts).send(openExisting), { tab, opened:false });
  for (const job of [
    { ...initial, url }, { ...firstRead, url }, { ...openExisting, allowOpen:true },
    { ...openExisting, browser:"edge" }, { ...read, site:"yunxiao", url, pinnedPreview:true },
  ]) rejected(job, opts);
  for (const address of [url + "?x", url + "#x", url + "/", url.replace("/req/", "/req/../req/"),
    url.replace("/req/", "/REQ/"), url.replace(".com/", ".com.extra/")])
    rejected({ ...openExisting, url:address }, {windows:[[address]]});
  rejected({ ...boundWrite, url }, { windows:[[defect]] });
  rejected(boundWrite, opts);
});

test("task and bug bindings stay distinct even for identical project and item IDs", () => {
  const task = defect.replace("/bug/", "/task/");
  const opts = { windows: [[task, defect]] };
  const b = browser(opts);
  assert.deepEqual(b.send({ ...initial, url: task }), { tab, opened: false });
  assert.equal(b.send({ ...firstRead, url: task }).tab, tab);
  assert.equal(b.send({ ...boundWrite, url: task }).tab, tab);
  rejected(boundWrite, opts);
  rejected({ ...boundWrite, url: task }, { windows: [[defect]] });
  for (const address of [task + "/", task + "?x", task + "#x", task.replace("/task/", "/story/"),
    task.replace("/task/", "/task/../task/"), task.replace("/task/", "/Task/")]) {
    rejected({ ...initial, url: address }, { windows: [[workbench]] });
  }
  const choices = browser({ windows: [[sameProject], [sameProject.replace("acme", "acme2")]] });
  const result = choices.send({ ...initial, url: task });
  assert.deepEqual(JSON.parse(result.result).windows.map(w => w.project), [true, false]);
  assert.deepEqual(choices.events, []);
});

test("a missing defect never brings Chrome forward, even when it restores the original selection", () => {
  for (const options of [{ instances: [[[workbench]], []] }, { windows: [[workbench]] }]) {
    const b = browser(options);
    assert.deepEqual(b.send(initial), { tab: "770/100/102", opened: true });
    assert.equal(b.front, 555);
    assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 102"]);
  }
});

test("foreground changes abort the preview without switching back or opening again", () => {
  const instances = [[], [[workbench]]];
  for (const focusAt of ["open", "restore", "navigate", "verify"]) {
    const b = browser({ instances, focusAt });
    assert.match(b.send(initial).error, /前台.*C10/);
    assert.equal(b.front, 771);
    assert.deepEqual(b.dispatches, [{ pid: 771, window: "100" }]);
    const expected = ["open 100", "restore 1"];
    if (focusAt === "navigate" || focusAt === "verify") expected.push("navigate 102");
    assert.deepEqual(b.events, expected);
  }
  const existing = { instances: [[[defect]], []] };
  const reusing = browser({ ...existing, focusAt: "verify" });
  assert.match(reusing.send(initial).error, /C10/);
  assert.deepEqual(reusing.events, []);
  const reading = browser({ ...existing, focusAt: "receipt" });
  assert.match(reading.send({ ...firstRead, pinnedPreview: true }).error, /C10/);
  assert.equal(reading.front, 770);
  for (const extra of [{ front: 771 }, { frontAfterRestore: 777 }]) {
    const b = browser({ instances, ...extra });
    assert.deepEqual(b.send(initial), { tab: "771/100/102", opened: true });
    assert.equal(b.front, extra.front ?? extra.frontAfterRestore);
  }
});

const builtInPages = ["chrome://newtab/", "chrome://new-tab-page/", "chrome://new-tab-page-third-party/"];

test("only a newly appended built-in tab can navigate, after selection is restored", () => {
  const opts = { instances: [[[workbench]], []], omitResult: true };
  for (const rendererURL of builtInPages) {
    const b = browser({ ...opts, rendererURL });
    assert.deepEqual(b.send(initial), { tab: "770/100/102", opened: true });
    assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 102"]);
    assert.deepEqual(b.stages.slice(-5), ["make", "insert", "confirm", "navigate", "verify"]);
  }
  for (const address of ["chrome-extension://example/newtab.html", "chrome://newtab/extra", other, defect]) {
    assert.match(rejected(initial, { ...opts, openURL: address }, ["open 100", "restore 1"]), /C08/);
    if (!address.startsWith("chrome-extension:")) assert.match(rejected(initial, { ...opts, rendererURL: address }, ["open 100", "restore 1", "execute 102"]), /默认页.*C08/);
  }
  assert.match(rejected(initial, { ...opts, ignoreRestore: true }, ["open 100", "restore 1"]), /C08/);
});

test("an unbound creation reply cannot claim an unrelated blank tab appearing later", () => {
  const opts = {
    instances: [[], [[workbench]]], omitResult: true, newTabs: 0,
    onDelay(instances) {
      opts.newTabs = 1;
      instances[1][0].tabs.push({});
    },
  };
  assert.match(rejected(initial, opts, ["open 100"]), /C08/);
});

test("new-tab loading delays do not spend the fallback ID lookup budget", () => {
  let elapsed = 0;
  const b = browser({
    instances: [[[workbench]], []], idSelectorError: -1708,
    now: () => elapsed, onDelay() { elapsed += 150; },
    rendererAt: n => n <= 7 ? "about:blank" : "chrome://newtab/",
  });
  assert.deepEqual(b.send(initial), { tab: "770/100/102", opened: true });
  assert.equal(elapsed, 1050);
  assert.equal(b.events.filter(e => e.startsWith("navigate")).length, 1);
});

test("a blank renderer is only polled until the built-in new tab is ready", () => {
  const instances = [[[workbench]], []];
  const b = browser({ instances, rendererAt: n => n === 1 ? "about:blank" : "chrome://new-tab-page/" });
  assert.deepEqual(b.send(initial), { tab: "770/100/102", opened: true });
  assert.deepEqual(b.events, ["open 100", "restore 1", "execute 102", "delay", "navigate 102"]);
  for (const openURL of ["about:blank", ""]) {
    const stalled = browser({ instances, openURL });
    assert.match(stalled.send(initial).error, /C09/);
    assert.deepEqual(stalled.events.filter(e => e !== "delay"), ["open 100", "restore 1"]);
  }
});

test("a user selecting the new tab or moving other tabs while Chrome loads prevents navigation", () => {
  for (const action of ["select", "reorder"]) {
    let selected;
    const b = browser({
      instances: [[], [[workbench, other]]],
      rendererAt: n => n === 1 ? "about:blank" : "chrome://newtab/",
      selection: () => selected,
      onDelay(instances) {
        const tabs = instances[1][0].tabs();
        if (action === "select") selected = tabs.length;
        else [tabs[0], tabs[1]] = [tabs[1], tabs[0]];
      },
    });
    assert.match(b.send(initial).error, /C08/, action);
    assert.deepEqual(b.events, ["open 100", "restore 1", "execute 103", "delay"]);
    assert.equal(b.dispatches.length, 1);
  }
});

test("a committed virtual URL can wait for its renderer without running the adapter", () => {
  for (const rendererURL of builtInPages) {
    const b = browser({ windows: [[defect]], rendererURL });
    for (const probe of [true, undefined]) {
      assert.deepEqual(b.send({ ...firstRead, probe }), { tab, result: JSON.stringify({ wait: true }) });
    }
    assert.deepEqual(b.events, ["execute 101", "execute 101"]);
  }
});

test("navigation denial or a lost receipt cannot trigger another navigation", () => {
  const instances = [[[workbench]], []];
  for (const denied of [-1743, -1744, -1712]) {
    const error = rejected(initial, { instances, denied }, ["open 100", "restore 1", "execute 102"]);
    assert.match(error, denied === -1712 ? /C09/ : /自动化/);
  }
  for (const [denied, hint] of [[12, /允许来自 Apple 事件的 JavaScript.*C09/], [13, /开发者工具策略.*C09/]]) {
    assert.match(rejected(initial, { instances, denied }, ["open 100", "restore 1", "execute 102"]), hint);
  }
  const b = browser({ instances, loseReceipt: true });
  assert.match(b.send(initial).error, /C09/);
  assert.deepEqual(b.send({ ...initial, background: undefined, allowOpen: false }), { tab: "770/100/102", opened: false });
  assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 102"]);
  assert.equal(b.dispatches.length, 1);
});

test("a missing defect opens in the sole Yunxiao window and keeps the previous tab", () => {
  for (const [options, target] of [
    [{ windows: [[other], [other, workbench, sameProject]] }, "770/200/204"],
    [{ instances: [[[other]], [[other, workbench, sameProject]]] }, "771/100/104"],
  ]) {
    const b = browser({ ...options, front: 555 });
    assert.deepEqual(b.send(initial), { tab: target, opened: true });
    assert.deepEqual(b.send(initial), { tab: target, opened: false });
    assert.deepEqual(b.events, ["open " + target.split("/")[1], "restore 1", "navigate " + target.split("/")[2]]);
    assert.deepEqual(b.dispatches, options.instances ? [{ pid: 771, window: "100" }] : []);
    assert.deepEqual(b.legacyAllocations, []);
    assert.equal(b.queries.windows, 4, "only the initial URL scan for each request");
    // Ordinary bug opens, completion and page scripts cannot use this route.
    rejected({ ...initial, background: undefined }, options);
    rejected({ ...initial, background: undefined, previousTab: target }, options);
    rejected(firstRead, options);
    rejected(boundWrite, options);
  }
});

test("ambiguous Yunxiao windows return only descriptive flags and bind the chosen anchor", () => {
  const b = browser({ instances: [
    [[other], [workbench, sameProject]],
    [[other, workbench, sameProject.replace("acme", "acme2")]],
  ] });
  const reply = b.send(initial);
  assert.deepEqual(Object.keys(reply), ["result"]);
  const { windows } = JSON.parse(reply.result);
  assert.deepEqual(windows, [
    { anchor: "770/200/201", position: 2, tabs: 2, active: true, project: true },
    { anchor: "771/100/102", position: 1, tabs: 3, active: false, project: false },
  ]);
  assert.equal(b.queries.windows, 3, "reuse the initial URL snapshots");
  assert.deepEqual(b.events, []);
  assert.deepEqual(b.dispatches, [], "dismissal without a choice must have no side effects");
  const chosen = { ...initial, windowAnchor: windows[1].anchor };
  assert.deepEqual(b.send(chosen), { tab: "771/100/104", opened: true });
  assert.deepEqual(b.send(chosen), { tab: "771/100/104", opened: false });
  assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 104"]);
  assert.deepEqual(b.dispatches, [{ pid: 771, window: "100" }]);
  assert.deepEqual(b.legacyAllocations, []);
});

test("the exact defect always wins unless a previous choice points elsewhere", () => {
  const opts = { windows: [[workbench], [workbench, defect]] };
  const b = browser(opts);
  const expected = { tab: "770/200/202", opened: false };
  assert.deepEqual(b.send(initial), expected);
  assert.deepEqual(b.send({ ...initial, windowAnchor: "770/200/201" }), expected);
  assert.deepEqual(b.events, []);
  const chosen = { ...initial, windowAnchor: "770/100/101" };
  rejected(chosen, opts);
  rejected(chosen, { windows: [[workbench, defect], [defect]] });
  const duplicate = browser({windows:[[workbench, defect], [defect]]});
  assert.deepEqual(JSON.parse(duplicate.send(initial).result).windows.map(row=>row.tabIndex), [2, 1]);
  assert.deepEqual(duplicate.events, []);
});

test("unverified, private and lookalike tabs cannot route a preview", () => {
  const invalid = [other, "https://devops.aliyun.com.example.org/",
    "https://devops.aliyun.com@example.org/", "https://devops.aliyun.com:8443/",
    "http://devops.aliyun.com/", "https://example.org/?next=" + workbench];
  assert.match(rejected(initial, { windows: [invalid, [other], [workbench]], incognito: 2 }), /云效工作台/);
  const normal = browser({ windows: [[workbench], [other], [workbench], [workbench]], incognito: 0 });
  const candidates = JSON.parse(normal.send(initial).result).windows;
  assert.deepEqual(candidates.map(c => c.position), [2, 3]);
  assert.deepEqual(normal.events, []);
  const options = { windows: [[workbench], [other]] };
  rejected(initial, { ...options, urls: i => i === 2 ? [workbench] : [other] });
  rejected(initial, { ...options, afterEnumeration: [] });
  rejected(initial, { ...options, privateAfter: true });
});

test("selection cannot migrate or authorize a different operation", () => {
  const chosen = { ...initial, windowAnchor: tab };
  const reordered = browser({ windows: [[workbench], [sameProject]], reverseWindows: true });
  assert.deepEqual(reordered.send(chosen), { tab: "770/100/102", opened: true });
  assert.deepEqual(reordered.events, ["open 100", "restore 1", "navigate 102"]);
  for (const options of [
    { windows: [[other], [workbench]] },
    { windows: [[other, workbench]] },
    { windows: [[workbench], [workbench]], incognito: 0 },
    { windows: [[workbench]], pid: 771 },
    { windows: [[other, defect]] },
  ]) rejected(chosen, options);
  for (const request of [
    ...[null, 42, 0, "", tab + "/1", "0/1/1", [tab]].map(windowAnchor => ({ ...initial, windowAnchor })),
    { ...chosen, background: undefined }, { ...chosen, previousTab: tab },
    ...[open, firstRead, boundWrite, { op: "check" }, { ...open, site: "link", url: other, allowOpen: false }]
      .map(r => ({ ...r, windowAnchor: tab })),
  ]) {
    const b = browser({ windows: [[workbench]] });
    assert.match(b.send(request).error, /无效/);
    assert.deepEqual(b.connections, []);
  }
});

test("a stalled or redirected navigation never repeats after restoring the original selection", () => {
  for (const [navigationURL, expected] of [
    ["about:blank", /C09/], ["chrome://newtab/", /C09/], ["https://example.org/login", /C08/],
  ]) {
    const opts = { windows: [[other], [workbench]], createdId: true, navigationURL };
    const b = browser(opts);
    assert.match(b.send(initial).error, expected);
    assert.deepEqual(b.events.filter(e => e !== "delay"), ["open 200", "restore 1", "navigate 202"]);
  }
});

test("a racing match in another window is never used after an open", () => {
  const options = {
    windows: [[other], [workbench]],
    urls: n => n === 3 ? [defect] : undefined,
  };
  const stalled = browser({ ...options, navigationURL: "about:blank" });
  assert.match(stalled.send(initial).error, /C09/);
  assert.deepEqual(stalled.events.filter(e => e !== "delay"), ["open 200", "restore 1", "navigate 202"]);
  assert.equal(stalled.queries.windows, 2);
  const loaded = browser(options);
  assert.deepEqual(loaded.send(initial), {tab:"770/200/202",opened:true});
  assert.equal(loaded.queries.windows, 2);
});

test("explicit permission check only contacts verified Chrome windows, never tabs or scripts", () => {
  const check = { op: "check" };
  const b = browser({ instances: [[[other]], [[defect]]] });
  assert.deepEqual(b.send(check), { result: "ready" });
  assert.deepEqual(b.connections, [770, 771]);
  assert.deepEqual(b.queries, { windows: 0, single: 0 });
  assert.deepEqual(b.events, []);
  assert.deepEqual(b.stages, ["input", "process", "windows"]);
  for (const field of ["code", "url", "site", "tab", "allowOpen", "probe", "background"]) {
    assert.match(b.send({ ...check, [field]: null }).error, /无效/);
  }
  assert.deepEqual(b.connections, [770, 771]);
  assert.match(rejected(check, { count: 0 }), /未找到/);
  assert.match(rejected(check, { incognito: 0 }), /普通窗口/);
  assert.match(rejected(check, { windowsError: -1743 }), /隐私与安全性.*自动化/);
  assert.match(rejected(check, { windowsError: -1744 }), /隐私与安全性.*自动化/);
});

test("background-only checks the same tab in a second Chrome process and fails closed on selection changes", () => {
  const instances = [[[other]], [[other, defect]]];
  const req = { ...write, site: "yunxiao", url: defect, tab: "771/100/102", backgroundOnly: true };
  for (const idSelectorError of [undefined, -1708]) {
    const b = browser({ instances, textIds: true, idSelectorError });
    assert.equal(b.send(req).tab, req.tab);
    assert.deepEqual(b.events, ["execute 102", "page 102"]);
    assert.match(rejected(req, { instances, activeTab: 1, idSelectorError }), /标签页正在使用/);
  }
  rejected(req, { instances, selection: n => n === 1 ? 1 : 2 });
  rejected(req, { instances, rendererVisibility: "visible" }, ["execute 102"]);
});

test("a unique exact background page in a second Chrome process works without activating a window", () => {
  for (const [site, address] of [["yunxiao", defect], ["link", "https://example.org/item?q=2#part"]]) {
    const b = browser({ instances: [[[other]], [[other], [other, address]]], front: 555 });
    const target = "771/200/202";
    const choose = site === "yunxiao" ? initial : { ...open, site, url: address, allowOpen: false };
    const view = { ...read, site, url: address, tab: target };
    assert.deepEqual(b.send(choose), { tab: target, opened: false });
    assert.equal(b.send({ ...view, probe: true }).tab, target);
    assert.equal(b.send(view).tab, target);
    assert.deepEqual(b.events, ["execute 202", "execute 202", "page 202", "execute 202", "page 202"]);
    assert.equal(b.stages.filter(s => s === "probe").length, 1);
    assert.deepEqual(b.stages.slice(5, 13), ["input", "process", "windows", "tabs", "verify", "probe", "probeCheck", "execute"]);
    assert.match(b.send({ ...view, tab: "770/200/202" }).error, /变化/);
    assert.equal(b.events.length, 5);
  }
  const normal = browser({ windows: [[defect], [defect]], incognito: 1 });
  assert.deepEqual(normal.send(initial), { tab, opened: false });
  assert.deepEqual(normal.queries, { windows: 1, single: 1 });
});

test("ambiguous or stale Chrome instances cannot choose a replacement tab or submit a write", () => {
  for (const req of [initial, firstRead, boundWrite]) {
    if (req !== initial) rejected(req, { instances: [[[defect]], [[defect]]] });
    rejected(req, { instances: [[[other]], [[other]]] });
    rejected(req, { instances: [[[defect]], [[other]]], currentByPid: { 771: { instance: "reused" } } });
    rejected(req, { instances: [[[defect]], [[other]]], afterEnumeration: [{}] });
    rejected(req, { windows: [[defect]], privateAfter: true });
  }
  const anotherProcess = { instances: [[[other]], [[defect]]] };
  rejected(firstRead, anotherProcess);
  rejected(boundWrite, anotherProcess);
  const authorized = browser(anotherProcess);
  assert.equal(authorized.send({ ...boundWrite, tab: "771/100/101" }).tab, "771/100/101");
  assert.deepEqual(authorized.events, ["execute 101", "page 101"]);
});

test("JavaScript probe is read-only and bound to the actual page, not a permission shortcut", () => {
  const opts = { windows: [[defect]] };
  const probe = ["execute 101"];
  assert.match(rejected(firstRead, { ...opts, denied: 12 }, probe), /开发者.*JavaScript/);
  assert.match(rejected(firstRead, { ...opts, denied: -1743 }, probe), /自动化/);
  rejected(firstRead, { ...opts, rendererURL: other }, probe);
  rejected(firstRead, { ...opts, navigateAfter: true }, probe);
  const loading = browser({ ...opts, rendererURL: "about:blank" });
  assert.deepEqual(loading.send(firstRead), { tab, result: JSON.stringify({ wait: true }) });
  assert.deepEqual(loading.events, probe);
  for (const req of [
    { ...read, probe: true }, { ...write, probe: true }, { ...open, background: true },
    { ...firstRead, probe: 1 }, { ...boundWrite, probe: true }, { ...boundWrite, background: true },
    { ...initial, probe: true }, { ...initial, background: "yes" }, { ...firstRead, background: true },
  ]) {
    const b = browser(opts);
    assert.match(b.send(req).error, /无效/);
    assert.deepEqual(b.connections, []);
  }
});

test("only a newly selected preview tab can restore the previous selection, never a user's later change", () => {
  const opts = { windows: [[url, other]], activeTab: 1 };
  const b = browser(opts);
  assert.deepEqual(b.send(initial), { tab: "770/100/103", opened: true });
  assert.deepEqual(b.send(initial), { tab: "770/100/103", opened: false });
  assert.deepEqual(b.events, ["open 100", "restore 2", "navigate 103"]);
  const moved = browser({ ...opts, switchedTo: 0 });
  assert.deepEqual(moved.send(initial), { tab: "770/100/103", opened: true });
  assert.deepEqual(moved.events, ["open 100", "navigate 103"]);
  assert.match(rejected(initial, { ...opts, reordered: true }, ["open 100"]), /C08/);
});

test("Yunxiao completion cannot rebind or reopen after a restart, tab closure or profile change", () => {
  const old = { ...open, site: "yunxiao", url: defect, previousTab: tab };
  const finish = { ...boundWrite, backgroundOnly: true };
  for (const opts of [
    { windows: [[other]] },
    { pid: 800, windows: [[defect, other]], activeTab: 1 },
    { instances: [[[other]], [[defect, other]]], activeTab: 1 },
  ]) {
    rejected(old, opts);
    rejected(finish, opts);
  }
  const current = browser({instances: [[[other]], [[defect, other]]], activeTab: 1});
  assert.equal(current.send({ ...finish, tab: "771/100/101" }).tab, "771/100/101");
  assert.deepEqual(current.events, ["execute 101", "page 101"]);
  rejected({ ...initial, previousTab:tab }, {windows:[[defect]]});
  rejected({ ...boundWrite, previousTab:tab }, {windows:[[defect]]});
  rejected({ ...old, previousTab:"invalid" }, {windows:[[defect]]});
});

const pinnedRead = { ...firstRead, pinnedPreview: true };
const nineUnrelated = Array.from({ length: 9 }, (_, i) => "https://other.invalid/" + i);

test("probe and page execution address the exact PID, window and tab even when all local IDs collide", () => {
  const b = browser({ instances: [[[defect]], [[defect]]], textIds: true, alias: true });
  const binding = "771/100/101";
  const result = JSON.stringify({ title: "模拟表格" });
  assert.deepEqual(b.send({ ...pinnedRead, tab: binding }), { tab: binding, result });
  assert.deepEqual(b.scripts, [{ phase: "probe", binding }, { phase: "execute", binding }]);
  assert.deepEqual(b.events, ["execute 101", "execute 101", "page 101"]);
  // A pinned preview is not authorization to write through duplicate tabs.
  assert.match(b.send({ ...boundWrite, tab: binding }).error, /多个/);
  assert.equal(b.scripts.length, 2);
  const single = browser({ windows: [[defect]] });
  assert.deepEqual(single.send(pinnedRead), { tab, result });
  assert.deepEqual(single.scripts, []);
});

test("PID replacement while building the script never reaches the new process", () => {
  for (const input of [pinnedRead, { ...pinnedRead, probe: undefined }, boundWrite]) {
    const b = browser({ instances: [[[defect]], []], relaunchDuringMake: true });
    assert.match(b.send(input).error, /C11/);
    assert.deepEqual(b.scripts, []);
    assert.deepEqual(b.events, []);
  }
});

test("an incomplete script event cannot reach any Chrome instance", () => {
  for (const fault of [{ missingAddress: true }, { coercionFails: true }, { dropParam: "----" }, { dropParam: "JvSc" }]) {
    const b = browser({ instances: [[[defect]], []], ...fault });
    assert.match(b.send(pinnedRead).error, /C11/);
    assert.deepEqual(b.scripts, []);
    assert.deepEqual(b.events, []);
  }
});

test("one native script failure exposes only a bounded code and the applicable setting", () => {
  for (const source of ["scriptError", "scriptFailure"]) {
    for (const [number, hint] of [
      [12, /允许来自 Apple 事件的 JavaScript/], [13, /开发者工具策略/],
      [-1743, /自动化/], [-1744, /自动化/], [-1712, /-1712/], [-1708, /-1708/],
      [-1728, /-1728/], [-12345, /-12345/], [87654321, /C12/],
    ]) {
      const b = browser({ instances: [[[defect]], [[other]]], [source]: number });
      const { error } = b.send(pinnedRead);
      assert.match(error, hint);
      if (number !== -1743 && number !== -1744) assert.match(error, /C12/);
      if (number !== 12) assert.doesNotMatch(error, /允许来自 Apple 事件的 JavaScript/);
      assert.doesNotMatch(error, /770|771|private|https|T-3|87654321/);
      assert.deepEqual(b.scripts, [{ phase: "probe", binding: tab }]);
      assert.deepEqual(b.events, []);
    }
  }
});

test("an unusable script reply never authorizes the adapter or a replay", () => {
  for (const replyFault of ["missing", "empty", "boolean", "invalid", "throw"]) {
    const b = browser({ instances: [[[defect]], []], replyFaultAt: "probe", replyFault });
    const { error } = b.send(pinnedRead);
    assert.match(error, /C13/);
    assert.doesNotMatch(error, /权限|自动化|允许来自|private|https/);
    assert.deepEqual(b.scripts, [{ phase: "probe", binding: tab }]);
    assert.deepEqual(b.events, ["execute 101"]);
  }
  const after = browser({ instances: [[[defect]], []], probeCheckFailure: true });
  assert.match(after.send(pinnedRead).error, /C14/);
  assert.deepEqual(after.events, ["execute 101"]);
  const stale = browser({ instances: [[[defect]], []], rendererURL: other });
  assert.match(stale.send(pinnedRead).error, /变化/);
  assert.deepEqual(stale.events, ["execute 101"]);
});

test("losing a native reply after execution never resends, including writes and navigation", () => {
  const binding = "771/100/101";
  for (const request of [pinnedRead, boundWrite]) {
    const b = browser({
      instances: [[[other]], [[defect]]], alias: true, replyFaultAt: "execute", replyFault: "lost",
    });
    assert.match(b.send({ ...request, tab: binding }).error, /C12/);
    const phases = request.probe ? ["probe", "execute"] : ["execute"];
    assert.deepEqual(b.scripts, phases.map(phase => ({ phase, binding })));
    assert.deepEqual(b.events, [...phases.map(() => "execute 101"), "page 101"]);
    assert.deepEqual(b.dispatches, []);
  }
  const b = browser({ instances: [[], [[workbench]]], replyFaultAt: "navigate", replyFault: "lost" });
  const { error } = b.send(initial);
  assert.match(error, /C09/);
  assert.match(error, /C12/);
  assert.deepEqual(b.scripts, [{ phase: "navigate", binding: "771/100/102" }]);
  assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 102"]);
});

test("one real detail among ten tabs is reused even if JXA aliases the same window twice", () => {
  for (const instances of [[[[defect,...nineUnrelated]], []], [[[workbench, ...nineUnrelated]], [[defect, ...nineUnrelated]]]]) {
    const b = browser({ instances, alias: true, textIds: true });
    const target = instances[1].length ? "771/100/101" : tab;
    assert.deepEqual(b.send(initial), {tab:target, opened:false});
    assert.equal(b.send({...pinnedRead,tab:target}).tab,target);
    assert.deepEqual(b.events, ["execute 101","execute 101","page 101"]);
  }
});

test("two PIDs, one workbench and no exact tab use one PID-addressed make even when SB allocation throws", () => {
  const b = browser({ instances: [[[workbench, ...nineUnrelated]], []], alias: true, textIds: true });
  const target = "770/100/111";
  assert.deepEqual(b.send(initial), { tab: target, opened: true });
  assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 111"]);
  assert.equal(b.send({ ...pinnedRead, tab: target }).tab, target);
  assert.deepEqual(b.send(initial), { tab: target, opened: false });
  assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 111", "execute 111", "execute 111", "page 111"]);
  assert.deepEqual(b.legacyAllocations, []);
  assert.deepEqual(b.dispatches, [{ pid: 770, window: "100" }]);
});

test("a failed make descriptor never sends or falls back to scripting class allocation", () => {
  for (const fault of [{ coercionFails: true }, { dropParam: "kocl" }, { dropParam: "insh" }]) {
    const b = browser({ instances: [[[workbench]], []], ...fault });
    assert.match(b.send(initial).error, /C06/);
    assert.deepEqual(b.dispatches, []);
    assert.deepEqual(b.legacyAllocations, []);
    assert.deepEqual(b.events, []);
  }
});

test("a PID reused after preparing the event prevents dispatch", () => {
  const b = browser({ instances: [[], [[workbench]]], relaunchDuringMake: true });
  assert.match(b.send(initial).error, /未新开/);
  assert.deepEqual(b.dispatches, []);
  assert.deepEqual(b.events, []);
});

test("send exceptions, error replies and automation denials never repeat a make in any PID", () => {
  for (const fault of ["sendError", "replyError"]) {
    for (const number of [-1708, -1712, -1743, -1744]) {
      const b = browser({ instances: [[], [[other], [workbench]]], [fault]: number });
      const { error } = b.send(initial);
      if (number === -1743 || number === -1744) assert.match(error, /隐私与安全性.*自动化/);
      else assert.ok(error.includes("C07") && error.includes(String(number)), error);
      assert.doesNotMatch(error, /770|771|private|https|T-3/);
      assert.deepEqual(b.dispatches, [{ pid: 771, window: "200" }]);
      assert.deepEqual(b.legacyAllocations, []);
      assert.deepEqual(b.events, []);
    }
  }
});

test("a lost reply after blank insertion never navigates the unconfirmed tab or retries", () => {
  for (const fault of [{ creationError: -1712 }, { lostReply: true }]) {
    const b = browser({ instances: [[[workbench]], []], ...fault });
    assert.match(b.send(initial).error, fault.lostReply ? /C07）/ : /C07.*-1712/);
    assert.deepEqual(b.events, ["open 100"]);
    assert.ok(b.send({ ...initial, allowOpen: false, background: undefined }).error);
    assert.deepEqual(b.dispatches, [{ pid: 770, window: "100" }]);
    assert.deepEqual(b.events, ["open 100"]);
  }
});

test("a make reply is checked against its window, new ID, unique addition and exact URL", () => {
  const instances = [[[workbench]], []];
  for (const [fault, expected] of [
    [{ replyWindow: "200" }, /C07/], [{ creationOverride: "101" }, /C08/],
    [{ creationOverride: "103" }, /C08/], [{ newTabs: 2 }, /C08/],
    [{ newTabs: 0 }, /C08/], [{ openURL: other }, /C08/],
    [{ omitResult: true, newTabs: 2 }, /C08/],
  ]) {
    const b = browser({ instances, ...fault });
    assert.match(b.send(initial).error, expected, JSON.stringify(fault));
    assert.deepEqual(b.dispatches, [{ pid: 770, window: "100" }]);
    assert.deepEqual(b.events.filter(event => event !== "delay" && !event.startsWith("restore")), ["open 100"]);
  }
  const b = browser({ instances, omitResult: true });
  assert.deepEqual(b.send(initial), { tab: "770/100/102", opened: true });
  assert.deepEqual(b.events, ["open 100", "restore 1", "navigate 102"]);
  assert.equal(b.dispatches.length, 1);
});

test("a background open avoids dynamic activeTab and falls back only for unsupported bulk IDs", () => {
  const opts = {
    instances: [[[other]], [[workbench, ...nineUnrelated]]],
    alias: true, createdId: true, textIds: true, activeTab: 5,
  };
  for (const extra of [{ faults: { 771: "activeTab" } }, { idSelectorError: -1708 }]) {
    const b = browser({ ...opts, ...extra });
    const target = "771/100/111";
    assert.deepEqual(b.send(initial), { tab: target, opened: true });
    assert.equal(b.send({ ...pinnedRead, tab: target }).tab, target);
    assert.deepEqual(b.send(initial), { tab: target, opened: false });
    assert.deepEqual(b.events, ["open 100", "restore 6", "navigate 111", "execute 111", "execute 111", "page 111"]);
  }
  for (const number of [-1743, -1744]) {
    assert.match(rejected(initial, { ...opts, idSelectorError: number }), /隐私与安全性/);
  }
  rejected(initial, { ...opts, idSelectorError: -1712 });
  rejected(initial, { ...opts, idSelectorError: -1708, instances: [[[workbench, ...Array(100).fill(other)]], []] });
  let elapsed = 0;
  rejected(initial, { ...opts, idSelectorError: -1708, now: () => elapsed += 250 });
});

test("unverified or changing selection stops before creating a preview tab", () => {
  const instances = [[[other]], [[workbench, other]]];
  for (const extra of [
    { faults: { 771: "activeTabIndex" } }, { activeTab: -1 }, { activeTab: 2 },
    { selection: n => n === 1 ? 1 : 2 },
  ]) {
    const b = browser({ instances, ...extra });
    assert.match(b.send(initial).error, /未新开/);
    assert.deepEqual(b.dispatches, []);
    assert.deepEqual(b.events, []);
  }
});

test("restoration checks all original positions and never repeats an uncertain open", () => {
  const opts = { instances: [[[other]], [[workbench, other, other]]], activeTab: 2, createdId: true };
  const moved = browser({ ...opts, swapNeighbors: true });
  assert.match(moved.send(initial).error, /C08/);
  assert.deepEqual(moved.events, ["open 100"]);
  assert.match(rejected(initial, { ...opts, creationError: -1744 }, ["open 100"]), /自动化/);
  for (const restoreError of [-1728, -1743]) {
    const b = browser({ ...opts, restoreError });
    assert.match(b.send(initial).error, restoreError === -1743 ? /自动化/ : /已新开.*恢复/);
    assert.deepEqual(b.events, ["open 100"]);
    assert.ok(b.send({ ...initial, allowOpen: false, background: undefined }).error);
    assert.deepEqual(b.events, ["open 100"]);
  }
});

test("distinct real targets with matching IDs in two processes require a specific tab", () => {
  const opts = {instances:[[[defect,...nineUnrelated]],[[defect,...nineUnrelated]]],alias:true,textIds:true};
  const b = browser(opts);
  const {windows} = JSON.parse(b.send(initial).result);
  assert.deepEqual(windows.map(w=>[w.anchor,w.tabIndex,w.tabs,w.active]),[[tab,1,10,true],["771/100/101",1,10,true]]);
  assert.deepEqual(b.events,[]);
  const second = windows[1].anchor;
  assert.deepEqual(b.send({...initial,tabAnchor:second}),{tab:second,opened:false});
  assert.equal(b.send({...pinnedRead,tab:second}).tab,second);
  rejected({...boundWrite,tab:second},opts);
  rejected({...firstRead,tab:second},opts);
  rejected({...initial,tabAnchor:second},{instances:[[[defect]],[[workbench]]]});
  rejected({...initial,tabAnchor:second},{windows:[[defect]]});
});

test("specific tab selection can disambiguate one window without opening or changing tabs", () => {
  const b = browser({windows:[[defect,other,defect]], activeTab:2});
  const {windows} = JSON.parse(b.send(initial).result);
  assert.deepEqual(windows.map(w=>[w.tabIndex,w.active]),[[1,false],[3,true]]);
  const second = windows[1].anchor;
  assert.deepEqual(b.send({...initial,tabAnchor:second}),{tab:second,opened:false});
  assert.equal(b.send({...pinnedRead,tab:second}).tab,second);
  assert.deepEqual(b.events,["execute 103","execute 103","page 103"]);
  for (const request of [
    {...initial,tabAnchor:tab,windowAnchor:tab}, {...initial,tabAnchor:"1/2/03"},
    {...firstRead,tabAnchor:tab}, {...boundWrite,pinnedPreview:true}, {...initial,pinnedPreview:true},
    {...initial,tabAnchor:tab,background:undefined}, {...firstRead,pinnedPreview:1},
  ]) rejected(request,{windows:[[defect]]});
});

test("when a new background tab stalls, a Chrome text ID restores selection and never leaves its window", () => {
  const b=browser({windows:[[other],[workbench]],textIds:true,createdId:true,navigationURL:"about:blank"});
  assert.match(b.send(initial).error,/C09/);
  assert.deepEqual(b.events.filter(e=>e!=="delay"),["open 200","restore 1","navigate 202"]);
  assert.ok(b.queries.windows<8,"do not rescan all windows while the new page loads");
  const wrong=browser({windows:[[workbench]],textIds:true,createdId:true,creationOverride:"103"});
  assert.ok(wrong.send(initial).error);
  assert.deepEqual(wrong.events,["open 100"]);
});

test("a repeated native window ID is counted once in its process; uncertainty cannot open a replacement", () => {
  const b=browser({windows:[[defect,...nineUnrelated]], repeatWindow:true});
  assert.deepEqual(b.send(initial),{tab,opened:false});
  assert.equal(b.send(pinnedRead).tab,tab);
  assert.deepEqual(b.events,["execute 101","execute 101","page 101"]);
  assert.match(rejected(initial, { count:2, bridgeError:-1743 }), /自动化/);
  for (const request of [pinnedRead,{...initial,tabAnchor:tab}]) {
    rejected(request,{windows:[[other,defect]]});
    rejected(request,{windows:[[other],[defect]]});
    rejected(request,{windows:[[defect]],privateAfter:true});
    rejected(request,{windows:[[defect]],afterEnumeration:[]});
  }
});

test("an inaccessible sibling can never select a page, create a tab, or authorize a write", () => {
  for (const fault of ["nil", "init", "windows", "mode", "id", "tabs"]) {
    for (const pid of [770, 771]) {
      const instances = [[[workbench]], [[workbench]]];
      const owner = pid === 771 ? 770 : 771;
      const anchor = owner + "/100/101";
      instances[owner - 770][0] = [defect, ...nineUnrelated];
      const opts = { instances, alias:true, textIds:true, faults:{[pid]:fault} };
      const b = browser(opts);
      const first = b.send(initial);
      assert.ok(first.result, JSON.stringify(first));
      assert.deepEqual(JSON.parse(first.result), {partial:true, windows:[
        {anchor, position:1, tabs:10, tabIndex:1, active:true, project:true}
      ]});
      assert.deepEqual(b.events,[]);
      assert.deepEqual(b.send({...initial,tabAnchor:anchor}),{tab:anchor,opened:false});
      assert.equal(b.send({...pinnedRead,tab:anchor}).tab,anchor);
      assert.deepEqual(b.events,["execute 101","execute 101","page 101"]);
      rejected({...boundWrite,tab:anchor},opts);
      rejected({...initial, windowAnchor:anchor},opts);
      rejected({...initial, background:undefined,previousTab:anchor},opts);
      rejected(initial,{...opts,instances:[[[workbench]],[[workbench]]]});
    }
  }
});

test("privacy denials are explicit and inaccessible windows emit a safe stage only", () => {
  const opts={instances:[[[defect]],[[workbench]]]};
  for(const req of [initial,{op:"check"},boundWrite]) {
    assert.match(rejected(req,{...opts,faults:{771:"denied"}}),/自动化/);
  }
  for(const [fault,stage] of [["init","C01"],["nil","C01"],["windows","C02"],["mode","C03"],["id","C04"],["tabs","C05"]]){
    const error = rejected(initial,{...opts,faults:{770:fault,771:fault}});
    assert.ok(error.includes(stage), error);
    assert.doesNotMatch(error,/770|771|private|https|TEST-/);
  }
});

test("PID-specific inventory does not depend on dynamic window and tab getters", () => {
  const b=browser({instances:[[[other]],[[defect,...nineUnrelated]]],faults:{770:"dynamic",771:"dynamic"},alias:true});
  assert.deepEqual(b.send(initial),{tab:"771/100/101",opened:false});
  assert.equal(b.send({...pinnedRead,tab:"771/100/101"}).tab,"771/100/101");
  assert.deepEqual(b.events,["execute 101","execute 101","page 101"]);
});

test("an unreadable neighbor cannot block a pinned tab in the same process", () => {
  for (const key of ["mode", "id"]) {
    for (const index of [0, 1]) {
      const windows = [[defect], [defect]];
      const options = { windows, badWindow: { [index]: key } };
      const b = browser(options);
      const anchor = index === 0 ? "770/200/201" : "770/100/101";
      const result = b.send(initial);
      assert.ok(result.result, JSON.stringify(result));
      const prompt = JSON.parse(result.result);
      assert.equal(prompt.partial, true);
      assert.deepEqual(prompt.windows.map(w => w.anchor), [anchor]);
      assert.equal(prompt.windows[0].position, 2 - index);
      assert.deepEqual(b.events, []);
      assert.deepEqual(b.send({ ...initial, tabAnchor: anchor }), { tab: anchor, opened: false });
      assert.equal(b.send({ ...pinnedRead, tab: anchor }).tab, anchor);
      rejected({ ...boundWrite, tab: anchor }, options);
      rejected({ ...initial, tabAnchor: anchor }, { windows, badWindow: { [1 - index]: key } });
      assert.match(rejected(initial, { ...options, windowDenied: true }), /隐私与安全性/);
    }
  }
});


const extensionPage = "chrome-extension://example/newtab.html";
test("a virtual new tab backed by an extension uses one native navigation on its own PID and tab", () => {
  for (const options of [{windows:[[workbench]]}, {instances:[[], [[workbench]]], alias:true}]) {
    const b = browser({...options, rendererAt: n => n === 1 ? extensionPage : defect});
    const binding = options.instances ? "771/100/102" : "770/100/102";
    assert.deepEqual(b.send(initial), {tab:binding, opened:true});
    assert.deepEqual(b.events, ["open 100", "restore 1", "execute 102", "set URL 102"]);
    assert.equal(b.send({...pinnedRead, tab:binding}).tab, binding);
    assert.equal(b.front, 555);
  }
});

test("a change during the extension check, a lost response or a redirect never dispatches a second navigation", () => {
  const options = {instances:[[], [[workbench]]], rendererURL:extensionPage};
  const before = ["open 100", "restore 1", "execute 102"];
  for (const change of [
    wins => wins[1][0].tabs().reverse(),
    wins => { wins[1][0].tabs().pop(); },
  ]) assert.match(rejected(initial, {...options, onExtension:change}, before), /C08/);
  assert.match(rejected(initial, {...options, loseReceipt:true}, before), /C09/);
  for (const [extra, reason] of [[{loseSetReply:true}, /C09/], [{navigationURL:other}, /C08/], [{focusAt:"set"}, /C10/]]) {
    const b = browser({...options, ...extra});
    assert.match(b.send(initial).error, reason);
    assert.deepEqual(b.events.filter(e => e !== "delay"), [...before, "set URL 102"]);
  }
});

test("Yunxiao only contacts the explicitly selected browser for checks, navigation, reads and edits", () => {
  for (const [key,bundle,scheme,name] of [
    ["chrome","com.google.Chrome","chrome","Chrome"], ["edge","com.microsoft.edgemac","edge","Microsoft Edge"],
    ["edgeDev","com.microsoft.edgemac.Dev","edge","Microsoft Edge Dev"], ["brave","com.brave.Browser","brave","Brave"],
    ["chromium","org.chromium.Chromium","chrome","Chromium"],
  ]) {
    const b = browser({bundle, windows:[[workbench]], openURL:scheme+"://newtab/"});
    const send = request => b.send({...request,browser:key});
    assert.deepEqual(send({op:"check"}), {result:"ready"});
    const result = send(initial);
    assert.deepEqual(result, {tab:"770/100/102",opened:true});
    for (const req of [pinnedRead,boundWrite]) assert.equal(send({...req,tab:result.tab}).tab, result.tab);
    const absent = browser({bundle,count:0});
    assert.ok(absent.send({...initial,browser:key}).error.includes(name));
    assert.deepEqual(absent.connections,[]);
    if (key !== "chrome") {
      const wrong = browser({bundle, current:{bundleIdentifier:"com.google.Chrome"}});
      assert.ok(wrong.send({...initial,browser:key}).error.includes(name));
      assert.deepEqual(wrong.connections,[]);
    }
  }
});

test("browser choice is strictly confined to the Yunxiao and permission check protocols", () => {
  for (const req of [open,read,write,{...open,site:"link",url:other,allowOpen:false}, {op:"check",extra:true}]) {
    assert.match(rejected({...req,browser:"edge"}),/无效/);
  }
  for (const key of ["",null,0,{},["chrome"],"__proto__","constructor","safari","com.google.Chrome"]) {
    for (const req of [initial,pinnedRead,boundWrite,{op:"check"}]) assert.match(rejected({...req,browser:key}),/无效/);
  }
});

test("only a newly opened pinned preview waits for an extension renderer, without executing the adapter", () => {
  const opts = {windows:[[defect]], rendererURL:extensionPage};
  const b = browser(opts);
  for (const probe of [true,undefined]) {
    assert.deepEqual(b.send({...pinnedRead,probe,newTabPreview:true}), {tab,result:JSON.stringify({wait:true})});
  }
  assert.deepEqual(b.events, ["execute 101", "execute 101"]);
  assert.match(rejected(pinnedRead, opts, ["execute 101"]), /变化/);
  for (const request of [initial,firstRead,boundWrite]) assert.match(rejected({...request,newTabPreview:true},opts),/无效/);
});

test("Feishu document actions bind wiki/docx and refuse grid, other sites and alternate browsers", () => {
  const site = "feishuDocument";
  for (const address of [url, url.replace("/wiki/", "/docx/")]) {
    const b = browser({windows:[[address]]});
    assert.match(rejected({...open,site,url:address,allowOpen:false},{windows:[[other]]}), /相同地址/);
    assert.deepEqual(b.send({...open,site,url:address,allowOpen:false}),{tab,opened:false});
    for (const request of [read,write]) {
      assert.equal(b.send({...request,site,url:address}).tab,tab);
      rejected({...request,site,url:address}, {windows:[[address,address]]});
      rejected({...request,site,url:address}, {windows:[[address]],incognito:0});
      rejected({...request,site,url:address}, {windows:[[address]],rendererURL:other}, ["execute 101"]);
    }
  }
  for(const invalid of [{site,browser:"edge"},{site,op:"select"},{site,op:"grid"},
    {site,url:other},{site,url:url+"?foo"},{site,url:url.replace("/wiki/","/sheets/")},
    {site,url:url.replace(".feishu.cn/",".feishu.cn.evil.test/")},{site,probe:true}]) {
    assert.match(rejected({...read,...invalid}), /无效/);
  }
});

test("canvas editing never proceeds with a second ordinary window or a background tab",()=>{
  const step={...read,op:"sheetSelect"};
  rejected(step,{front:770,windows:[[url],[other]]});
  rejected(step,{front:770,windows:[[url,other]],activeTab:1});
  rejected(step,{front:456});
  assert.equal(browser({front:770}).send(step).tab,tab);
});

test("explicit login only reveals a unique existing work item without executing a script", () => {
  const job = {site:"yunxiao",op:"login",url:defect.replace("/bug/","/req/")};
  const b = browser({windows:[[other,job.url]], front:111});
  assert.deepEqual(b.send(job), {tab:"770/100/102",opened:false});
  assert.deepEqual(b.events,["restore 2","activate 770"]);
  for (const invalid of [{code:"document.title"},{allowOpen:true},{url:other},{site:"link"},{browser:"edge"}])
    rejected({...job,...invalid},{windows:[[job.url]]});
  rejected(job,{windows:[[job.url,job.url]]});
  rejected(job,{windows:[[other]]});
  rejected(job,{instances:[[[job.url]],[[other]]]});
  rejected(job,{windows:[[other],[job.url]],incognito:0});
  rejected(job,{windows:[[other],[job.url]]},["restore 1"]);
});
