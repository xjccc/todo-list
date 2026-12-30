// osascript -l JavaScript. Only Rust supplies the page expression, via stdin.
ObjC.import("Foundation");
ObjC.import("AppKit");

const pageURL = /^https:\/\/[a-z0-9-]{1,128}\.feishu\.cn\/wiki\/[A-Za-z0-9_-]{1,128}$/;
const bugURL = /^https:\/\/devops\.aliyun\.com\/projex\/project\/[a-zA-Z0-9_-]{1,128}\/bug\/[a-zA-Z0-9_-]{1,128}$/;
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
  if (!r || typeof r.url !== "string") return null;
  if (r.site === "yunxiao") {
    if (!bugURL.test(r.url) || !["open", "read", "write"].includes(r.op)) return null;
  } else if (r.site === "link") {
    const lookup = r.op === "open" && r.allowOpen === false;
    const read = r.op === "read" && r.allowOpen === undefined;
    if ((!lookup && !read) || r.url.length > 4096 || !linkURL.test(r.url)) return null;
  } else if (r.site !== undefined || !pageURL.test(r.url)) return null;
  if (r.op === "open") {
    if (r.allowOpen !== undefined && typeof r.allowOpen !== "boolean") return null;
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

const chromeBundle = "com.google.Chrome";

function chromePID(app) {
  if (hasTerminated(app)) return null;
  const policy = processInteger(app, "activationPolicy");
  if (policy === 1 || policy === 2) return null; // Accessory or prohibited, not a regular GUI app.
  if (policy !== 0 || ObjC.unwrap(app.bundleIdentifier) !== chromeBundle) throw new Error("Invalid Chrome identity");
  const pid = processInteger(app, "processIdentifier");
  if (pid === -1) return null; // AppKit record without a corresponding process.
  if (pid <= 0) throw new Error("Invalid Chrome PID");
  return pid;
}

function chromeProcess() {
  const failed = { error: "系统无法核实 Google Chrome 进程，请待浏览器启动完成后重新核对" };
  try {
    const apps = applicationRecords($.NSRunningApplication.runningApplicationsWithBundleIdentifier(chromeBundle));
    let selected;
    for (const app of apps) {
      const pid = chromePID(app);
      if (pid === null) continue;
      if (selected && (selected.pid !== pid || !selected.app.isEqual(app))) {
        return { error: "检测到多个 Google Chrome 主进程，请只保留要使用的浏览器实例" };
      }
      selected = { app, pid };
    }
    if (!selected) return { error: "未找到运行中的 Google Chrome 主进程，请打开正式版 Chrome 普通窗口" };

    // Confirm the same application instance still owns this PID before sending Apple events.
    const { app, pid } = selected;
    const current = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (!current || !app.isEqual(current) || chromePID(current) !== pid) return failed;
    return { pid, app };
  } catch (_) {
    return failed;
  }
}

// Query all URLs with one Apple event per window, including during the
// about:blank wait. Keep only Chrome's object specifier for an exact match.
function findTab(windows, url) {
  let match;
  for (const win of windows) {
    const urls = win.tabs.url();
    const tabs = win.tabs();
    if (!Array.isArray(urls) || urls.length !== tabs.length || !urls.every(u => typeof u === "string")) return changed;
    const index = urls.indexOf(url);
    if (index < 0) continue;
    if (match || index !== urls.lastIndexOf(url)) {
      return { error: "Chrome 有多个同地址标签页，请只保留一个" };
    }
    match = { win, tab: tabs[index] };
  }
  return match;
}

function targetError(target, win) {
  const current = chromeProcess();
  if (current.error) return current;
  if (current.pid !== target.pid || !target.app.isEqual(current.app) || win.mode() !== "normal") return changed;
}

function dispatch(r) {
  mark("process");
  const target = chromeProcess();
  if (target.error) return target;
  const pid = target.pid;
  if (r.tab && !r.tab.startsWith(pid + "/")) return changed;
  mark("windows");
  const chrome = Application(pid);
  const windows = chrome.windows();
  if (!windows.length || windows.some(w => w.mode() !== "normal")) {
    return { error: "请打开 Chrome 普通窗口并关闭隐身窗口" };
  }

  mark("tabs");
  let match = findTab(windows, r.url);
  let opened = false;
  if (!match) {
    if (r.site === "link" && r.op === "open") return { error: "请先在 Chrome 普通窗口打开与输入完全一致的链接，再确认读取" };
    if (r.op !== "open" || r.allowOpen === false) return changed;
    if (windows.length !== 1) return { error: "Chrome 有多个窗口，请在目标窗口手动打开准确的链接" };
    const error = targetError(target, windows[0]);
    if (error) return error;
    mark("open");
    windows[0].tabs.push(chrome.Tab({ url: r.url }));
    opened = true;
    match = findTab(windows, r.url);
    // Chrome can return the new tab while the URL still reads about:blank.
    // Wait only for the one navigation already requested.
    for (let i = 0; r.site === "yunxiao" && !match && i < 10; i++) {
      delay(0.15);
      match = findTab(windows, r.url);
    }
    if (!match) return { error: "未能确认新标签页，请核对 Chrome 已打开的页面" };
  }
  if (match.error) return match;

  // Keep the Chrome object specifiers returned by the enumeration, never
  // the active tab or a positional index that could now refer to a neighbor.
  mark("verify");
  const error = targetError(target, match.win);
  if (error) return error;
  const tab = [pid, match.win.id(), match.tab.id()].join("/");
  if (!binding.test(tab) || match.tab.url() !== r.url) return changed;
  if (r.op === "open") return { tab, opened };
  if (tab !== r.tab) return changed;
  if ((r.op === "select" || r.op === "grid") && match.win.activeTab().id() !== match.tab.id()) {
    return { error: "请先在 Chrome 窗口选中目标表格标签，再核对填写内容" };
  }
  if (r.op === "select" && (processInteger($.NSWorkspace.sharedWorkspace.frontmostApplication, "processIdentifier") !== pid
      || windows[0].id() !== match.win.id())) return changed;

  // Also check the committed URL inside the renderer, after Apple event delivery.
  const javascript = "location.href === " + JSON.stringify(r.url) + " && (\n" + r.code + "\n)";
  const loading = r.site === "yunxiao" && r.op === "read"
    ? 'location.href === "about:blank" ? JSON.stringify({wait:true}) : ' : "";
  mark("execute");
  const result = match.tab.execute({ javascript: loading + javascript });
  mark("receipt");
  if (typeof result !== "string" || match.tab.url() !== r.url) return changed;
  return { tab, result };
}

function run() {
  let r;
  try {
    mark("input");
    r = request();
  } catch (_) {
    return JSON.stringify({ error: "无法读取 Chrome 自动化请求，请重新检查输入" });
  }
  if (!r) return JSON.stringify({ error: "浏览器请求无效，请检查链接与操作" });
  try {
    return JSON.stringify(dispatch(r));
  } catch (err) {
    // Apple event errors can contain page contents. Never echo them or retry.
    if (err.number === -1743 || err.number === -1744) {
      return JSON.stringify({ error: "请在系统设置 → 隐私与安全性 → 自动化中允许控制 Google Chrome" });
    }
    if (stage === "windows") return JSON.stringify({ error: "无法连接 Chrome 普通窗口，请核对系统自动化授权及浏览器状态" });
    if (stage === "tabs") return JSON.stringify({ error: "无法获取 Chrome 标签页地址，请检查窗口及标签页状态" });
    if (stage === "open") return JSON.stringify({ error: "无法确认新标签页，请先核对 Chrome 已打开的页面" });
    if (stage === "verify" || stage === "receipt") return JSON.stringify(changed);
    return JSON.stringify({ error: "请核对 Chrome 页面及「显示 → 开发者 → 允许来自 Apple 事件的 JavaScript」权限" });
  }
}
