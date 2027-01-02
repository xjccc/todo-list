// osascript -l JavaScript. Only Rust supplies the page expression, via stdin.
ObjC.import("Foundation");
ObjC.import("AppKit");

const pageURL = /^https:\/\/[a-z0-9-]{1,128}\.feishu\.cn\/wiki\/[A-Za-z0-9_-]{1,128}$/;
const documentURL = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]{1,128}$/;
const workItemURL = /^https:\/\/devops\.aliyun\.com\/projex\/project\/[a-zA-Z0-9_-]{1,128}\/(?:bug|task|req)\/[a-zA-Z0-9_-]{1,128}$/;
// Rust has already canonicalized the public HTTPS URL. Require an authority
// without credentials or a custom port, and keep the entire path/query/hash.
const linkURL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^\s\\\x00-\x1f\x7f]*$/;
const binding = /^[1-9]\d*\/[1-9]\d*\/[1-9]\d*$/;
const changed = { error: "Chrome 窗口、标签页或地址已变化，请重新核对" };

// Fixed markers only. Rust can identify the blocked Apple event even when
// osascript must be stopped before it can return a JSON reply.
let stage;
function mark(name) {
  stage = name;
  $.NSFileHandle.fileHandleWithStandardError.writeData($(name + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
}

function request() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const text = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
  const r = JSON.parse(ObjC.unwrap(text));
  if (r && r.browser !== undefined) {
    if (typeof r.browser !== "string" || !Object.prototype.hasOwnProperty.call(browsers, r.browser)
        || (r.op !== "check" && r.site !== "yunxiao")) return null;
  }
  if (r && r.op === "check") return Object.keys(r).every(k => k === "op" || k === "browser") ? r : null;
  if (!r || typeof r.url !== "string") return null;
  // Only an explicit main-window login request may reveal an existing
  // Yunxiao tab. No page script, alternate browser or new tab is accepted.
  if (r.op === "login") return r.site === "yunxiao" && workItemURL.test(r.url)
    && Object.keys(r).every(key => ["op","site","url"].includes(key)) ? r : null;
  if (r.backgroundOnly !== undefined && (r.backgroundOnly !== true ||
      !(r.op === "read" || r.op === "write" || (r.op === "open" && r.allowOpen === false)))) return null;
  if (r.background !== undefined &&
      (r.background !== true || r.site !== "yunxiao" || r.op !== "open" ||
       (!r.backgroundOnly && r.allowOpen !== true))) return null;
  if (r.pinnedPreview !== undefined &&
      (r.pinnedPreview !== true || r.site !== "yunxiao" || r.op !== "read")) return null;
  if (r.newTabPreview !== undefined && (r.newTabPreview !== true || !r.pinnedPreview)) return null;
  if (r.tabAnchor !== undefined && (r.background !== true || r.windowAnchor !== undefined ||
      typeof r.tabAnchor !== "string" || !binding.test(r.tabAnchor))) return null;
  if (r.windowAnchor !== undefined &&
      (r.background !== true || typeof r.windowAnchor !== "string" || !binding.test(r.windowAnchor))) return null;
  // Older completion requests could create a foreground tab or inherit a
  // matching URL after a restart. Completions now use the original tab ID.
  if (r.previousTab !== undefined) return null;
  if (r.probe !== undefined && (r.probe !== true || r.op !== "read" || !r.site)) return null;
  if (r.site === "yunxiao") {
    if (!workItemURL.test(r.url) || !["open", "read", "write"].includes(r.op)) return null;
    if (r.op === "open" && !r.background && r.allowOpen !== false) return null;
    if (r.url.split("/").slice(-2)[0] === "req"
        && (r.browser !== undefined || r.pinnedPreview || r.probe || (r.op === "open" && r.allowOpen !== false))) return null;
  } else if (r.site === "feishuDocument") {
    if (!documentURL.test(r.url) || r.probe !== undefined) return null;
    if (r.op === "open") {
      if (typeof r.allowOpen !== "boolean") return null;
    } else if (!["read", "write"].includes(r.op) || r.allowOpen !== undefined) return null;
  } else if (r.site === "link") {
    const lookup = r.op === "open" && r.allowOpen === false;
    const read = r.op === "read" && r.allowOpen === undefined;
    if ((!lookup && !read) || r.url.length > 4096 || !linkURL.test(r.url)) return null;
  } else if (r.site !== undefined || !pageURL.test(r.url)) return null;
  if (["sheetFocus","sheetCopy","sheetSelect"].includes(r.op)) {
    const copy = r.op === "sheetCopy";
    const fields = ["op","tab","url","code",...(copy ? ["generation"] : [])];
    if (r.site !== undefined || !Object.keys(r).every(key => fields.includes(key))
        || (copy && (!Number.isSafeInteger(r.generation) || r.generation < 0))) return null;
    return typeof r.tab === "string" && binding.test(r.tab) && typeof r.code === "string" && r.code.trim() ? r : null;
  }
  if (r.op === "open") {
    // A missing permission must never mean "create a tab".
    if (typeof r.allowOpen !== "boolean") return null;
    return r.tab == null && r.code == null ? r : null;
  }
  if ((r.op === "read" || r.op === "write" || r.op === "select" || r.op === "grid") && typeof r.tab === "string" && binding.test(r.tab)
      && typeof r.code === "string" && r.code.trim()) return r;
  return null;
}

// Shallow unwrap keeps the NSRunningApplication handles. Use the JS array
// length instead of comparing a bridged NSUInteger with a JS number.
function applicationRecords(array) {
  const records = ObjC.unwrap(array);
  if (!Array.isArray(records)) throw new Error("Invalid AppKit application list");
  return records;
}

// KVC boxes these scalar properties as NSNumber. Read its decimal string so
// pid_t and NSInteger don't depend on the bridge's native integer width.
function processInteger(app, key) {
  const text = ObjC.unwrap(app.valueForKey(key).stringValue);
  const value = Number(text);
  if (typeof text !== "string" || !/^(?:0|-?[1-9]\d*)$/.test(text) || !Number.isSafeInteger(value)) {
    throw new Error("Invalid AppKit " + key);
  }
  return value;
}

function hasTerminated(app) {
  const value = processInteger(app, "terminated");
  if (value === 1) return true;
  if (value === 0) return false;
  throw new Error("Invalid AppKit termination status");
}

// One invocation handles one native request. Never enumerate other browsers
// or use the system default if the selected application isn't running.
const browsers = {
  chrome: { bundle: "com.google.Chrome", name: "Chrome" },
  edge: { bundle: "com.microsoft.edgemac", name: "Microsoft Edge", scheme: "edge" },
  edgeDev: { bundle: "com.microsoft.edgemac.Dev", name: "Microsoft Edge Dev", scheme: "edge" },
  brave: { bundle: "com.brave.Browser", name: "Brave", scheme: "brave" },
  chromium: { bundle: "org.chromium.Chromium", name: "Chromium" },
};
let browser = browsers.chrome;

function chromePID(app) {
  if (hasTerminated(app)) return null;
  const policy = processInteger(app, "activationPolicy");
  if (policy === 1 || policy === 2) return null; // Accessory or prohibited, not a regular GUI app.
  if (policy !== 0 || ObjC.unwrap(app.bundleIdentifier) !== browser.bundle) throw new Error("Invalid Chrome identity");
  const pid = processInteger(app, "processIdentifier");
  if (pid === -1) return null; // AppKit record without a corresponding process.
  if (pid <= 0) throw new Error("Invalid Chrome PID");
  return pid;
}

function chromeProcess() {
  const failed = { error: "系统无法核实 Google Chrome 进程，请待浏览器启动完成后重新核对" };
  try {
    const apps = applicationRecords($.NSRunningApplication.runningApplicationsWithBundleIdentifier(browser.bundle));
    const targets = [];
    for (const app of apps) {
      const pid = chromePID(app);
      if (pid === null) continue;
      const previous = targets.find(target => target.pid === pid);
      if (previous) {
        if (!previous.app.isEqual(app)) return failed;
        continue;
      }
      // Check every instance before addressing any of them with Apple events.
      const current = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
      if (!current || !app.isEqual(current) || chromePID(current) !== pid) return failed;
      targets.push({ app, pid });
    }
    if (!targets.length) return { error: "未找到运行中的 Google Chrome 主进程，请打开正式版 Chrome 普通窗口" };
    return { targets };
  } catch (_) {
    return failed;
  }
}

function isYunxiao(address) {
  return typeof address === "string" && address.startsWith("https://devops.aliyun.com/");
}

// JXA's Application(pid) can resolve multiple PIDs to the same app. For
// simultaneous instances bind discovery, tab creation and execution by PID.
function processChrome(pid) {
  ObjC.import("ScriptingBridge");
  const app = $.SBApplication.alloc.initWithProcessIdentifier(pid);
  if (!app || (typeof app.isNil === "function" && app.isNil())) throw new Error("No Chrome process");
  return bridgeChrome(app);
}

// Chrome's scripting dictionary codes for window (cwin) and tab (CrTb).
// Access the native collections directly, without JXA's dynamic getters.
const chromeWindows = 0x6377696e;
const chromeTabs = 0x43725462;

function bridgeChrome(app) {
  function checked(value, owner = app) {
    const error = owner.lastError;
    if (error && !error.isNil()) throw { number: processInteger(error, "code") };
    if (value == null) throw new Error("No Chrome response");
    return value;
  }
  // Resolve collections to object references before indexing.
  function objects(array) {
    const items = array.get;
    const refs = checked(Array.isArray(items) ? items : ObjC.unwrap(items));
    if (!Array.isArray(refs)) throw new Error("Invalid Chrome collection");
    return refs;
  }
  const list = (array, name) => checked(ObjC.deepUnwrap(array.arrayByApplyingSelector($.NSSelectorFromString(name))));
  const field = (item, key) => checked(ObjC.unwrap(item.valueForKey(key)), item);
  function wrapTab(raw) {
    return {
      id: () => field(raw, "id"),
      url: () => field(raw, "URL"),
    };
  }
  function wrapWindow(raw) {
    const collection = () => raw.elementArrayWithCode(chromeTabs);
    const tabs = () => objects(collection()).map(wrapTab);
    tabs.url = () => list(collection(), "URL");
    tabs.id = () => list(collection(), "id");
    return {
      tabs,
      id: () => field(raw, "id"),
      mode: () => field(raw, "mode"),
      get activeTabIndex() { return () => checked(processInteger(raw, "activeTabIndex"), raw); },
      set activeTabIndex(index) { raw.setValueForKey($.NSNumber.numberWithInt(index), "activeTabIndex"); checked(true, raw); },
    };
  }
  return {
    windows: () => objects(app.elementArrayWithCode(chromeWindows)).map(wrapWindow),
  };
}

// Four-character Apple event codes include significant trailing spaces.
function aeCode(name) {
  return name.charCodeAt(0) * 0x1000000 + name.charCodeAt(1) * 0x10000
    + name.charCodeAt(2) * 0x100 + name.charCodeAt(3);
}

function missingDescriptor(value) {
  return !value || (typeof value.isNil === "function" && value.isNil());
}

function chromeRecord(fields, type) {
  const result = $.NSAppleEventDescriptor.recordDescriptor;
  for (const key of Object.keys(fields)) {
    if (missingDescriptor(fields[key])) throw new Error("Missing Apple event field");
    result.setDescriptorForKeyword(fields[key], aeCode(key));
  }
  const typed = result.coerceToDescriptorType(aeCode(type));
  if (missingDescriptor(typed)) throw new Error("Missing Apple event record");
  return typed;
}

function chromeObject(kind, id, container) {
  const AE = $.NSAppleEventDescriptor;
  return chromeRecord({
    want: AE.descriptorWithTypeCode(kind),
    form: AE.descriptorWithEnumCode(aeCode("ID  ")),
    seld: AE.descriptorWithString(chromeId(id)),
    from: container,
  }, "obj ");
}

function chromeWindowObject(windowId) {
  return chromeObject(chromeWindows, windowId, $.NSAppleEventDescriptor.nullDescriptor);
}

function chromeEvent(pid, suite, command, parameters) {
  const AE = $.NSAppleEventDescriptor;
  const address = AE.descriptorWithProcessIdentifier(pid);
  if (missingDescriptor(address)) throw new Error("Missing Chrome address");
  const event = AE.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
    aeCode(suite), aeCode(command), address, -1, 0);
  for (const key of Object.keys(parameters)) {
    const code = aeCode(key);
    if (missingDescriptor(parameters[key])) throw new Error("Missing Chrome parameter");
    event.setParamDescriptorForKeyword(parameters[key], code);
    if (missingDescriptor(event.paramDescriptorForKeyword(code))) throw new Error("Incomplete Chrome event");
  }
  return event;
}

// A URL on "make" or a later AppleScript setURL can bring Chrome to the
// foreground. Only request a native new tab at the end of the bound window.
function makeChromeTabEvent(pid, windowId) {
  const AE = $.NSAppleEventDescriptor;
  const position = AE.descriptorWithEnumCode(aeCode("end "));
  return chromeEvent(pid, "core", "crel", {
    kocl: AE.descriptorWithTypeCode(chromeTabs),
    insh: chromeRecord({ kobj: chromeWindowObject(windowId), kpos: position }, "insl"),
  });
}

// Chrome's scripting.sdef: execute (CrSu/ExJa) targets a tab specifier,
// with a separate JvSc text parameter. Never resolve the current active tab.
function makeChromeScriptEvent(pid, windowId, tabId, javascript) {
  return chromeEvent(pid, "CrSu", "ExJa", {
    "----": chromeObject(chromeTabs, tabId, chromeWindowObject(windowId)),
    JvSc: $.NSAppleEventDescriptor.descriptorWithString(javascript),
  });
}

function checkedChromeReply(reply) {
  const error = reply.paramDescriptorForKeyword(aeCode("errn"));
  if (!missingDescriptor(error) && error.int32Value !== 0) throw { number: error.int32Value };
  return reply;
}

// One send only. A missing reply does not mean the command was not executed.
function sendChromeEvent(event, timeout) {
  const failure = Ref();
  // kAEWaitReply | kAENeverInteract, without kAECanSwitchLayer.
  const reply = event.sendEventWithOptionsTimeoutError(0x13, timeout, failure);
  if (missingDescriptor(reply)) {
    const error = failure[0];
    throw { number: missingDescriptor(error) ? 0 : processInteger(error, "code") };
  }
  return checkedChromeReply(reply);
}

function chromeScriptText(reply) {
  const result = reply.paramDescriptorForKeyword(aeCode("----"));
  // The renderer contract is always text. Never coerce a number, boolean,
  // missing value or object specifier into an apparently valid receipt.
  if (missingDescriptor(result) ||
      result.descriptorType !== $.NSAppleEventDescriptor.descriptorWithString("ready").descriptorType) {
    throw new Error("Unexpected Chrome script reply");
  }
  return ObjC.unwrap(result.stringValue);
}

function executeTabScript(target, tabId, javascript) {
  let failure = "C11";
  try {
    const event = target.pidBound ? makeChromeScriptEvent(target.pid, target.id, tabId, javascript) : null;
    if (target.pidBound) {
      // A PID alone is not an application identity across a Chrome restart.
      const current = $.NSRunningApplication.runningApplicationWithProcessIdentifier(target.pid);
      if (!current || !target.app.isEqual(current) || chromePID(current) !== target.pid) {
        throw new Error("Chrome process changed");
      }
    }
    failure = "C12";
    const result = target.pidBound ? sendChromeEvent(event, 6) : target.tab.execute({ javascript });
    failure = "C13";
    const text = target.pidBound ? chromeScriptText(result) : result;
    if (typeof text !== "string" || !text.length) throw new Error("Empty Chrome script reply");
    return text;
  } catch (err) {
    throw { scriptFailure: failure, number: err && err.number };
  }
}

function sendChromeTabEvent(event, windowId) {
  const tab = sendChromeEvent(event, 8).paramDescriptorForKeyword(aeCode("----"));
  // Some successful replies omit a stable tab ID. Still require the unique
  // inventory addition and exact URL in the same window below.
  if (missingDescriptor(tab) || tab.descriptorType !== aeCode("obj ")) return null;
  const field = (object, key) => object.descriptorForKeyword(aeCode(key));
  if (field(tab, "form").enumCodeValue !== aeCode("ID  ")) return null;
  const win = field(tab, "from");
  if (field(tab, "want").typeCodeValue !== chromeTabs || field(win, "want").typeCodeValue !== chromeWindows
      || field(win, "form").enumCodeValue !== aeCode("ID  ")
      || chromeId(ObjC.unwrap(field(win, "seld").stringValue)) !== windowId) {
    throw new Error("Unexpected Chrome tab");
  }
  return chromeId(ObjC.unwrap(field(tab, "seld").stringValue));
}

// Chrome declares text IDs. Some versions bridge them as numbers.
function chromeId(id) {
  if (typeof id === "string" && /^[1-9]\d*$/.test(id)) return id;
  if (Number.isSafeInteger(id) && id > 0) return String(id);
  throw new Error("Invalid Chrome object ID");
}

function windowKey(target) {
  return target.pid + "/" + chromeId(target.win.id());
}

function tabKey(target) {
  return windowKey(target) + "/" + chromeId(target.tab.id());
}

// Only a rejected bulk selector (errAEEventNotHandled) permits individual
// ID reads. Bound the cost for this one preview and leave room for its new tab.
let idLookupBudgetMs = 1000;
function previewIds(win, reserve = 0) {
  try {
    return win.tabs.id().map(chromeId);
  } catch (err) {
    if (!err || err.number !== -1708) throw err;
    // Only charge the individual lookups, not the time spent waiting for
    // a native new-tab document between inventory checks.
    const start = Date.now();
    const tabs = win.tabs();
    if (tabs.length + reserve > 32) throw err;
    const ids = [];
    for (const tab of tabs) {
      ids.push(chromeId(tab.id()));
      if (Date.now() - start >= idLookupBudgetMs) throw err;
    }
    idLookupBudgetMs -= Math.max(0, Date.now() - start);
    return ids;
  }
}

// A selected tab must never migrate to another window or account.
function boundTab(windows, anchor) {
  const [pid, windowId, tabId] = anchor.split("/");
  const target = windows.find(w => w.pid === Number(pid) && chromeId(w.win.id()) === windowId);
  if (!target || target.win.mode() !== "normal") return changed;
  const ids = previewIds(target.win);
  const index = ids.indexOf(tabId);
  if (index < 0) return changed;
  const tab = target.win.tabs()[index];
  if (!tab || chromeId(tab.id()) !== tabId) return changed;
  return { ...target, tab, tabIndex: index + 1 };
}

// Neither URLs nor titles leave the driver as part of a choice.
function findTab(windows, url, candidates, allowPartial = false, issue) {
  const matches = [];
  for (const target of windows) {
    const { win } = target;
    let urls, tabs;
    try {
      if (win.mode() !== "normal") return changed;
      urls = win.tabs.url();
      tabs = win.tabs();
    } catch (err) {
      issue = scanIssue("C05", err);
      if (!allowPartial) return issue;
      continue;
    }
    if (!Array.isArray(urls) || urls.length !== tabs.length || !urls.every(u => typeof u === "string")) return changed;
    if (candidates && urls.some(isYunxiao)) candidates.push({ target, tabs, urls });
    for (let i = urls.indexOf(url); i >= 0; i = urls.indexOf(url, i + 1)) {
      matches.push({ ...target, tab: tabs[i], tabIndex: i + 1, tabs: tabs.length });
    }
  }
  if (!matches.length) return issue;
  if (matches.length === 1 && !issue) return matches[0];
  if (!candidates) return { error: "Chrome 中有多个相同链接，请只保留一个该地址的标签页" };
  const rows = [];
  const visited = new Set();
  for (const match of matches) {
    if (match.win.mode() !== "normal" || match.tab.url() !== url) return changed;
    const anchor = tabKey(match);
    if (visited.has(anchor)) continue;
    visited.add(anchor);
    rows.push({
      anchor, position: match.position, tabs: match.tabs, tabIndex: match.tabIndex,
      active: match.win.activeTabIndex() === match.tabIndex, project: true,
    });
  }
  if (issue) return { result: JSON.stringify({ windows: rows, partial: true }) };
  return rows.length === 1 ? matches[0] : { result: JSON.stringify({ windows: rows }) };
}

function previewDestination(r, candidates) {
  if (r.windowAnchor) {
    const [pid, winId, tabId] = r.windowAnchor.split("/");
    const key = pid + "/" + winId;
    const candidate = candidates.find(c => windowKey(c.target) === key);
    if (!candidate) return changed;
    const { target, tabs, urls } = candidate;
    const index = urls.findIndex((u, i) => isYunxiao(u) && String(tabs[i].id()) === tabId);
    return index < 0 ? changed : { target, key, anchor: tabs[index] };
  }
  if (!candidates.length) return { error: "请在目标 Chrome 窗口打开云效工作台，再读取工作项" };
  if (candidates.length === 1) {
    const { target, tabs, urls } = candidates[0];
    return { target, key: windowKey(target), anchor: tabs[urls.findIndex(isYunxiao)] };
  }
  const project = r.url.split("/").slice(0, -2).join("/");
  const windows = [];
  for (const { target, tabs, urls } of candidates) {
    const anchor = windowKey(target) + "/" + tabs[urls.findIndex(isYunxiao)].id();
    if (!binding.test(anchor) || target.win.mode() !== "normal") return changed;
    windows.push({
      anchor, position: target.position, tabs: tabs.length,
      active: isYunxiao(urls[target.win.activeTabIndex() - 1]),
      project: urls.some(u => u.startsWith(project) && /^(?:[/?#]|$)/.test(u.slice(project.length))),
    });
  }
  return { result: JSON.stringify({ windows }) };
}

function validDestination(choice, selected) {
  const { target, key, anchor } = choice;
  const id = windowKey(target) + "/" + anchor.id();
  return binding.test(id) && id.startsWith(key + "/") && (!selected || id === selected)
    && isYunxiao(anchor.url()) && target.win.mode() === "normal";
}

function targetError(targets, win) {
  const current = chromeProcess();
  if (current.error) return current;
  if (current.targets.length !== targets.length || !targets.every(target =>
    current.targets.some(now => now.pid === target.pid && target.app.isEqual(now.app))
  ) || win.mode() !== "normal") return changed;
}

const unverifiedTab = { error: "Chrome 新标签页或目标窗口已变化，请核对已打开的页面（C08）" };
const customPage = { error: "新标签页不是 Chrome 默认页，未跳转。请在目标窗口打开详情后读取（C08）" };
const focusChanged = { error: "Chrome 已切到前台，已停止本次联动，请核对当前页面（C10）" };
function newTabPages() {
  const schemes = browser.scheme ? ["chrome", browser.scheme] : ["chrome"];
  return schemes.flatMap(scheme => ["newtab", "new-tab-page", "new-tab-page-third-party"]
    .map(page => scheme + "://" + page + "/"));
}

function frontPID() {
  return processInteger($.NSWorkspace.sharedWorkspace.frontmostApplication, "processIdentifier");
}

function gainedFocus(front, pid) {
  return front !== null && front !== pid && frontPID() === pid;
}

function isAppend(before, after, id) {
  return after.length === before.length + 1 && after[before.length] === id &&
    before.every((old, i) => old === after[i]);
}

// Chrome may select the appended tab. Do not override a later user switch.
function restoreSelection(previous, win, createdId) {
  try {
    const ids = previewIds(win);
    if (!isAppend(previous.ids, ids, createdId)) return unverifiedTab;
    if (win.activeTabIndex() !== ids.length) return;
    win.activeTabIndex = previous.index;
    if (win.activeTabIndex() !== previous.index) return unverifiedTab;
  } catch (err) {
    if (automationDenied(err)) throw err;
    return { error: "Chrome 已新开标签页，未能恢复原选中标签，请核对当前页面（C08）" };
  }
}

// Chrome may expose chrome://newtab/ while an extension renders the document.
// Set only the new tab's URL property, addressing both containers by native ID.
function navigateExtensionTab(target, tabId, url) {
  const tab = chromeObject(chromeTabs, tabId, chromeWindowObject(target.id));
  const AE = $.NSAppleEventDescriptor;
  const property = chromeRecord({
    want: AE.descriptorWithTypeCode(aeCode("prop")), form: AE.descriptorWithEnumCode(aeCode("prop")),
    seld: AE.descriptorWithTypeCode(aeCode("URL ")), from: tab,
  }, "obj ");
  const event = chromeEvent(target.pid, "core", "setd", {
    "----": property, data: AE.descriptorWithString(url),
  });
  sendChromeEvent(event, 6);
}

function navigatePreview(target, added, url, targets, tookFocus) {
  const nativeNewTabs = newTabPages();
  const { win, id } = target;
  const { tab, createdId, originalIds } = added;
  const javascript = '(() => { if (location.href === "about:blank") return "loading"; '
    + 'if (location.protocol === "chrome-extension:") return "extension"; '
    + 'if (!' + JSON.stringify(nativeNewTabs) + '.includes(location.href)) return "changed"; '
    + 'location.href = ' + JSON.stringify(url) + '; return "navigating"; })()';
  let sent = false;
  mark("navigate");
  for (let attempt = 0; attempt <= 15; attempt++) {
    if (attempt) delay(0.15);
    if (tookFocus()) return focusChanged;
    if (win.mode() !== "normal" || chromeId(win.id()) !== id || chromeId(tab.id()) !== createdId) {
      return unverifiedTab;
    }
    const address = tab.url();
    if (sent && address === url) return { ...target, tab };
    if (address === "" || address === "about:blank") continue;
    if (!nativeNewTabs.includes(address)) return sent ? unverifiedTab : customPage;
    if (sent) continue;
    const error = targetError(targets, win);
    if (error) return error;
    // While the new document was loading the user may have selected it,
    // moved a tab, or opened another. Never navigate through a stale index.
    const ids = previewIds(win);
    const selected = win.activeTabIndex();
    if (!isAppend(originalIds, ids, createdId) || !Number.isInteger(selected)
        || selected < 1 || selected >= ids.length) return unverifiedTab;
    if (tookFocus()) return focusChanged;
    const result = executeTabScript({ ...target, tab }, createdId, javascript);
    if (result === "loading") continue;
    if (result === "changed") return customPage;
    if (result === "extension") {
      // The renderer only reported its type. No navigation has been attempted.
      if (targetError(targets, win) || chromeId(win.id()) !== id || chromeId(tab.id()) !== createdId
          || !isAppend(originalIds, previewIds(win), createdId) || win.activeTabIndex() !== selected
          || tab.url() !== address) return unverifiedTab;
      if (tookFocus()) return focusChanged;
      navigateExtensionTab(target, createdId, url);
    } else if (result !== "navigating") throw new Error("Unknown navigation result");
    sent = true;
    if (tookFocus()) return focusChanged;
    if (tab.url() === url) return { ...target, tab };
  }
  return { error: "Chrome 新标签页未能加载原地址，请核对页面，未重试（C09）" };
}

// Identify the single append before doing anything to the new page. Some
// Chrome versions only expose its ID through the updated tab inventory.
function appendedTab(win, id, previous, known) {
  if (known && previous.ids.includes(known)) return null;
  for (let attempt = 0; attempt <= 10; attempt++) {
    if (attempt) delay(0.15);
    if (win.mode() !== "normal" || chromeId(win.id()) !== id) return null;
    const after = previewIds(win);
    // With no ID in the reply, a blank tab appearing on a later poll
    // could have been opened by the user. Never adopt it.
    if (known && after.length === previous.ids.length && after.every((item, i) => item === previous.ids[i])) continue;
    const createdId = after[previous.ids.length];
    if (!createdId || previous.ids.includes(createdId) || (known && known !== createdId)
        || !isAppend(previous.ids, after, createdId)) return null;
    const tab = win.tabs()[previous.ids.length];
    if (!tab || chromeId(tab.id()) !== createdId) return null;
    return { tab, createdId, originalIds: previous.ids };
  }
  return null;
}

function openPreview(target, url, targets, front = frontPID()) {
  const { win, chrome, id, pid, pidBound } = target;
  const unconfirmed = { error: "无法核对 Chrome 原选中标签，未新开页面" };
  let previous;
  try {
    const ids = previewIds(win, 1);
    const index = win.activeTabIndex();
    if (!Number.isInteger(index) || index <= 0 || index > ids.length || new Set(ids).size !== ids.length) return unconfirmed;
    const tabs = win.tabs();
    if (tabs.length !== ids.length || chromeId(tabs[index - 1].id()) !== ids[index - 1]) return unconfirmed;
    previous = { ids, index };
  } catch (err) {
    if (automationDenied(err)) throw err;
    return unconfirmed;
  }
  mark("make");
  const created = pidBound ? makeChromeTabEvent(pid, id) : chrome.Tab();
  if (!created || targetError(targets, win) || chromeId(win.id()) !== id
      || win.activeTabIndex() !== previous.index) return unconfirmed;
  const tookFocus = () => gainedFocus(front, pid);
  if (tookFocus()) return focusChanged;
  mark("insert");
  let newId;
  if (pidBound) {
    newId = sendChromeTabEvent(created, id);
  } else {
    win.tabs.push(created);
    try { newId = created.id(); } catch (err) {
      if (automationDenied(err)) throw err;
      // Verify by inventory below. Never issue another creation event.
    }
  }
  mark("confirm");
  const activated = tookFocus();
  const known = newId == null || newId === "" || newId === 0 || newId === "0" ? null : chromeId(newId);
  const added = appendedTab(win, id, previous, known);
  if (!added) return unverifiedTab;
  const error = restoreSelection(previous, win, added.createdId);
  if (error) return error;
  if (activated || tookFocus()) return focusChanged;
  return navigatePreview(target, added, url, targets, tookFocus);
}

function automationDenied(err) {
  return err && (err.number === -1743 || err.number === -1744);
}

// One inaccessible instance does not invalidate an explicitly confirmed,
// already-open preview in another. Never infer uniqueness from a partial scan.
function scanIssue(step, err) {
  if (automationDenied(err)) throw err;
  const messages = {
    C01: "无法连接 Chrome 进程",
    C02: "无法读取 Chrome 窗口列表",
    C03: "无法核实 Chrome 窗口类型",
    C04: "无法核实 Chrome 窗口编号",
    C05: "无法读取 Chrome 标签页列表",
  };
  return { error: messages[step] + "（" + step + "），请核对浏览器状态和系统自动化授权" };
}

function inventory(targets, pinned, wiki, allowPartial) {
  const windows = [];
  let issue;
  for (const { pid, app } of targets) {
    if (pinned && !pinned.startsWith(pid + "/")) continue;
    let chrome, entries;
    try {
      chrome = targets.length > 1 ? processChrome(pid) : Application(pid);
      entries = chrome.windows();
      if (!Array.isArray(entries)) throw new Error("Invalid Chrome windows");
    } catch (err) {
      issue = scanIssue(chrome ? "C02" : "C01", err);
      if (!allowPartial) return issue;
      continue;
    }
    let position = 0;
    const seenWindows = new Set();
    for (const win of entries) {
      let step = "C03";
      try {
        const mode = win.mode();
        if (!wiki && mode === "incognito") continue;
        if (mode !== "normal") return { error: "请打开 Chrome 普通窗口并关闭隐身窗口" };
        step = "C04";
        const id = chromeId(win.id());
        if (seenWindows.has(id)) continue;
        seenWindows.add(id);
        if (pinned && !pinned.startsWith(pid + "/" + id + "/")) continue;
        windows.push({ pid, app, id, chrome, win, pidBound: targets.length > 1, position: ++position });
      } catch (err) {
        issue = scanIssue(step, err);
        if (!allowPartial && !pinned) return issue;
        // Keep the displayed ordinal even if a preceding window is unavailable.
        position++;
      }
    }
  }
  if (!windows.length) return issue || (pinned ? changed : { error: "请打开 Chrome 普通窗口" });
  return { windows, issue };
}

function dispatch(r) {
  mark("process");
  const discovery = chromeProcess();
  if (discovery.error) return discovery;
  const targets = discovery.targets;
  const reuseOnly = r.op === "open" && r.allowOpen === false && r.site !== "link";
  const front = r.backgroundOnly || r.background || r.pinnedPreview || reuseOnly ? frontPID() : null;
  // The wiki/grid adapters also control native selection. Keep their stricter
  // single-process and ordinary-window contract.
  const wiki = r.op !== "check" && (!r.site || r.site === "feishuDocument");
  if (wiki && targets.length !== 1) return { error: "检测到多个 Google Chrome 主进程，请只保留要使用的浏览器实例" };
  if (r.op === "login" && targets.length !== 1) return {error:"请在原 Chrome 窗口登录云效，再回到待办继续"};
  if (r.tab && !targets.some(target => r.tab.startsWith(target.pid + "/"))) return changed;
  mark("windows");
  const pinned = r.pinnedPreview ? r.tab : r.tabAnchor;
  const allowPartial = r.background && !pinned && !r.windowAnchor;
  const scan = inventory(targets, pinned, wiki || r.op === 'login', allowPartial);
  if (scan.error) return scan;
  const { windows, issue } = scan;
  if (r.op === "check") return { result: "ready" };

  mark("tabs");
  const candidates = r.background && !pinned ? [] : undefined;
  let match = pinned ? boundTab(windows, pinned) : findTab(windows, r.url, candidates, allowPartial, issue);
  if (match && match.error) return match;
  if (match && match.result) return r.windowAnchor ? changed : match;
  if (!match && reuseOnly) {
    const page = r.site === "yunxiao" ? "云效工作项" : "飞书页面";
    const next = r.backgroundOnly ? "，切到同一窗口的其他标签后再继续" : "，再从本步继续";
    return { error: "未找到相同地址的" + page + "。请先在 Chrome 普通窗口打开该链接" + next };
  }
  let choice;
  if (candidates && (windows.length > 1 || r.windowAnchor) && (!match || r.windowAnchor)) {
    choice = previewDestination(r, candidates);
    if (!choice.target) return choice;
    // A concurrent exact match may only be reused in the chosen window.
    if (match && (windowKey(match) !== choice.key || !validDestination(choice, r.windowAnchor))) return changed;
  }
  let opened = false;
  if (!match) {
    if (r.op === "login") return {error:"请在 Chrome 登录并打开原工作项，再回到待办继续"};
    if (r.site === "link" && r.op === "open") return { error: "请先在 Chrome 普通窗口打开与输入完全一致的链接，再确认读取" };
    if (r.op !== "open" || r.allowOpen === false) return changed;
    if (!choice && windows.length !== 1) return { error: "Chrome 有多个窗口，请在目标窗口手动打开准确的链接" };
    const target = choice ? choice.target : windows[0];
    const { win, chrome } = target;
    const error = targetError(targets, win);
    if (error) return error;
    mark("open");
    if (choice && !validDestination(choice, r.windowAnchor)) return changed;
    if (r.background) {
      match = openPreview(target, r.url, targets, front);
    } else {
      win.tabs.push(chrome.Tab({ url: r.url }));
      match = findTab(windows, r.url);
    }
    opened = true;
    if (!match) return { error: "未能确认新标签页，请核对 Chrome 已打开的页面" };
  }
  if (match.error) return match;

  // Keep the Chrome object specifiers returned by the enumeration, never
  // the active tab or a positional index that could now refer to a neighbor.
  mark("verify");
  const error = targetError(targets, match.win);
  if (error) return error;
  const pid = match.pid;
  const tab = tabKey(match);
  if (pinned && tab !== pinned) return changed;
  if (choice && !tab.startsWith(choice.key + "/")) return changed;
  if (!binding.test(tab) || match.tab.url() !== r.url) return changed;
  if (gainedFocus(front, pid)) return focusChanged;
  const inUse = { error: "目标标签页正在使用。请在同一窗口切到其他标签，再回到待办核对并继续。" };
  function selectionIssue() {
    if (!r.backgroundOnly) return;
    // The PID-bound ScriptingBridge exposes the selected index, not an
    // activeTab getter. Verify stable ids on both sides of the selection.
    const active = match.win.activeTabIndex();
    const ids = previewIds(match.win);
    if (!Number.isInteger(active) || !ids[active - 1] || active !== match.win.activeTabIndex()
        || ids[match.tabIndex - 1] !== chromeId(match.tab.id()) || new Set(ids).size !== ids.length) return changed;
    if (active === match.tabIndex) return inUse;
  }
  const selected = selectionIssue();
  if (selected) return selected;
  if (r.op === "login") {
    const tabs = match.win.tabs();
    if (chromeId(tabs[match.tabIndex-1].id()) !== chromeId(match.tab.id()) || match.tab.url() !== r.url) return changed;
    match.win.activeTabIndex = match.tabIndex;
    const same = () => !targetError(targets,match.win) && match.win.activeTabIndex() === match.tabIndex
      && chromeId(match.win.activeTab().id()) === chromeId(match.tab.id()) && match.tab.url() === r.url;
    if (!same()) return changed;
    if (windows.length > 1 && windows[0].id !== match.id) match.win.index = 1;
    const first = () => chromeId(match.chrome.windows()[0].id()) === match.id;
    if (!same() || !first()) return changed;
    match.chrome.activate();
    return same() && first() ? {tab, opened:false} : changed;
  }
  if (r.op === "open") return { tab, opened };
  if (tab !== r.tab) return changed;
  const sheetCommand = r.op === "sheetFocus" || r.op === "sheetCopy";
  const sheetSelect = r.op === "sheetSelect";
  if ((sheetCommand || sheetSelect) && windows.length !== 1) return changed;
  if ((sheetCommand || sheetSelect || r.op === "select" || r.op === "grid") && match.win.activeTab().id() !== match.tab.id()) {
    return { error: "请先在 Chrome 窗口选中目标表格标签，再核对填写内容" };
  }
  if ((sheetSelect || r.op === "select" || r.op === "sheetCopy") && (processInteger($.NSWorkspace.sharedWorkspace.frontmostApplication, "processIdentifier") !== pid
      || windows[0].win.id() !== match.win.id())) return changed;

  // Also check the committed URL inside the renderer, after Apple event delivery.
  const [, windowId, tabId] = tab.split("/");
  if (windowId !== match.id) return changed;
  const exact = "location.href === " + JSON.stringify(r.url);
  // Recheck inside the renderer in case the user switched tabs after the
  // Apple event was sent. Never submit a second script to recover a write.
  const guard = r.backgroundOnly ? 'document.visibilityState === "hidden" && !document.hasFocus() ? ' : "";
  const guarded = code => guard + exact + " ? " + code + ' : "different-url"' + (guard ? ' : "tab-in-use"' : "");
  const javascript = guarded("(\n" + r.code + "\n)");
  const pendingExtension = r.newTabPreview ? 'location.protocol === "chrome-extension:" || ' : "";
  const loading = r.site === "yunxiao" && r.op === "read"
    ? "(" + pendingExtension + '"about:blank" === location.href || ' + JSON.stringify(newTabPages())
      + '.includes(location.href)) ? JSON.stringify({wait:true}) : ' : "";
  if (r.probe) {
    mark("probe");
    const probe = executeTabScript(match, tabId, loading + guarded('"ready"'));
    mark("probeCheck");
    if (targetError(targets, match.win) || tabKey(match) !== tab || match.tab.url() !== r.url) return changed;
    if (gainedFocus(front, pid)) return focusChanged;
    if (loading && probe === JSON.stringify({ wait: true })) return { tab, result: probe };
    if (r.backgroundOnly && probe === "tab-in-use") return inUse;
    if (probe === "different-url") return changed;
    if (probe !== "ready") return { error: "Chrome 脚本检测回执无效，未读取页面（C13）" };
    const afterProbe = selectionIssue();
    if (afterProbe) return afterProbe;
  }
  mark("execute");
  const result = executeTabScript(match, tabId, loading + javascript);
  mark("receipt");
  if (r.backgroundOnly && result === "tab-in-use") return inUse;
  if (result === "different-url" || tabKey(match) !== tab || match.tab.url() !== r.url) return changed;
  if (gainedFocus(front, pid)) return focusChanged;
  // A same-process tab switch is invisible to the frontmost PID check.
  const afterScript = selectionIssue();
  if (afterScript) {
    return r.op === "write"
      ? { error: "写入期间标签页状态变化，请核对网页结果，勿重复操作。" }
      : afterScript;
  }
  if (sheetCommand) {
    const same = () => !targetError(targets,match.win) && tabKey(match) === tab
      && match.tab.url() === r.url && chromeId(match.win.activeTab().id()) === tabId;
    if (result !== JSON.stringify({ok:true}) || !same()) return changed;
    if (r.op === "sheetFocus") {
      if (frontPID() !== pid) match.chrome.activate();
    } else {
      // Use Chrome's own CrSu/Cop command, only on the exact tab. Never
      // send system keystrokes or fall back to copying the active tab.
      const selected = match.win.tabs.byId(tabId);
      if (chromeId(selected.id()) !== tabId || selected.url() !== r.url || frontPID() !== pid
          || Number($.NSPasteboard.generalPasteboard.changeCount) !== r.generation) return changed;
      selected.copySelection();
    }
    if (!same()) return changed;
  }
  return { tab, result };
}

// Only explicit Chrome script errors describe a profile preference (12) or
// a DevTools restriction (13). Other failures do not imply missing consent.
function scriptError(err) {
  const code = err.scriptFailure;
  const number = err.number;
  const detail = Number.isInteger(number) && number !== 0 && Math.abs(number) <= 32767
    ? "，错误 " + number : "";
  const hint = "（" + (stage === "navigate" ? "C09 / " : "") + code + detail + "）";
  if (code === "C11") return "Chrome 脚本请求准备失败，未发送" + hint;
  if (code === "C13") return "Chrome 脚本回执无效，未重试" + hint;
  if (number === 12) return "请在目标 Chrome 窗口的「显示 → 开发者」中开启「允许来自 Apple 事件的 JavaScript」" + hint;
  if (number === 13) return "目标页面的 Chrome 开发者工具策略不允许执行脚本" + hint;
  const action = stage === "probe" ? "脚本检测" : stage === "navigate" ? "新标签页跳转" : "页面脚本";
  if (number === -1712) return "Chrome " + action + "超时，未重试" + hint;
  return "Chrome " + action + "未能确认结果，未重试" + hint;
}

function run() {
  const output = runRequest();
  if (browser === browsers.chrome) return output;
  const reply = JSON.parse(output);
  if (reply.error) reply.error = reply.error.replace(/(?:Google )?Chrome/g, browser.name);
  return JSON.stringify(reply);
}

function runRequest() {
  let r;
  try {
    mark("input");
    r = request();
  } catch (_) {
    return JSON.stringify({ error: "无法读取 Chrome 自动化请求，请重新检查输入" });
  }
  if (!r) return JSON.stringify({ error: "浏览器请求无效，请检查链接与操作" });
  try {
    browser = browsers[r.browser || "chrome"];
    return JSON.stringify(dispatch(r));
  } catch (err) {
    // Apple event errors can contain page contents. Never echo them or retry.
    if (automationDenied(err)) {
      return JSON.stringify({ error: "请在系统设置 → 隐私与安全性 → 自动化中允许控制 Google Chrome" });
    }
    if (stage === "windows") return JSON.stringify({ error: "无法连接 Chrome 普通窗口，请核对系统自动化授权及浏览器状态" });
    if (stage === "tabs") return JSON.stringify({ error: "无法获取 Chrome 标签页地址，请检查窗口及标签页状态" });
    if (stage === "open") return JSON.stringify({ error: "无法确认新标签页，请先核对 Chrome 已打开的页面" });
    if (stage === "make") return JSON.stringify({ error: "Chrome 无法准备新标签页，未发送创建请求（C06）" });
    if (stage === "insert") {
      const code = err && Number.isInteger(err.number) && err.number < 0 && err.number >= -32768
        ? "，系统错误 " + err.number : "";
      return JSON.stringify({ error: "新标签页创建结果未确认，请先核对 Chrome，未重试（C07" + code + "）" });
    }
    if (stage === "confirm") return JSON.stringify({ error: "无法核对 Chrome 新标签页，未重试（C08）" });
    if (err && err.scriptFailure) return JSON.stringify({ error: scriptError(err) });
    if (stage === "navigate") return JSON.stringify({ error: "Chrome 新标签页跳转未确认，未重试（C09）" });
    if (stage === "probeCheck") return JSON.stringify({ error: "Chrome 脚本检测后无法核实原标签，已停止读取（C14）" });
    if (stage === "verify" || stage === "receipt") return JSON.stringify(changed);
    return JSON.stringify({ error: "无法核实 Chrome 页面状态，未重试" });
  }
}
