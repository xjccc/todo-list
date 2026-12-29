// osascript -l JavaScript. Only Rust supplies the page expression, via stdin.
ObjC.import("Foundation");
ObjC.import("AppKit");

const pageURL = /^https:\/\/[a-z0-9-]{1,128}\.feishu\.cn\/wiki\/[A-Za-z0-9_-]{1,128}$/;
const bugURL = /^https:\/\/devops\.aliyun\.com\/projex\/project\/[a-zA-Z0-9_-]{1,128}\/bug\/[a-zA-Z0-9_-]{1,128}$/;
const binding = /^[1-9]\d*\/[1-9]\d*\/[1-9]\d*$/;
const changed = { error: "Chrome 窗口、标签页或地址已变化，请重新核对" };

function request() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const text = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
  const r = JSON.parse(ObjC.unwrap(text));
  if (!r || typeof r.url !== "string") return null;
  if (r.site === "yunxiao") {
    if (!bugURL.test(r.url) || !["open", "read", "write"].includes(r.op)) return null;
  } else if (r.site !== undefined || !pageURL.test(r.url)) return null;
  if (r.op === "open") {
    if (r.allowOpen !== undefined && typeof r.allowOpen !== "boolean") return null;
    return r.tab == null && r.code == null ? r : null;
  }
  if ((r.op === "read" || r.op === "write" || r.op === "select" || r.op === "grid") && typeof r.tab === "string" && binding.test(r.tab)
      && typeof r.code === "string" && r.code.trim()) return r;
  return null;
}

// AppKit scalars may cross the JXA bridge as numbers or boxed NSNumbers.
function nativeInteger(value) {
  const n = typeof value === "number" ? value : ObjC.unwrap(value);
  if (!Number.isSafeInteger(n)) throw new Error("Invalid AppKit integer");
  return n;
}

function hasTerminated(app) {
  const value = ObjC.unwrap(app.valueForKey("terminated"));
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw new Error("Invalid AppKit termination status");
}

const chromeBundle = "com.google.Chrome";

function chromePID(app) {
  if (hasTerminated(app)) return null;
  const policy = nativeInteger(app.activationPolicy);
  if (policy === 1 || policy === 2) return null; // Accessory or prohibited, not a regular GUI app.
  if (policy !== 0 || ObjC.unwrap(app.bundleIdentifier) !== chromeBundle) throw new Error("Invalid Chrome identity");
  const pid = nativeInteger(app.processIdentifier);
  if (pid === -1) return null; // AppKit record without a corresponding process.
  if (pid <= 0) throw new Error("Invalid Chrome PID");
  return pid;
}

function chromeProcess() {
  const failed = { error: "系统无法核实 Google Chrome 进程，请待浏览器启动完成后重新核对" };
  try {
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(chromeBundle);
    const count = nativeInteger(apps.count);
    if (count < 0) return failed;
    let selected;
    for (let i = 0; i < count; i++) {
      const app = apps.objectAtIndex(i);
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
    return { pid };
  } catch (_) {
    return failed;
  }
}

function dispatch(r) {
  const target = chromeProcess();
  if (target.error) return target;
  const pid = target.pid;
  if (r.tab && !r.tab.startsWith(pid + "/")) return changed;
  const chrome = Application(pid);
  const windows = chrome.windows();
  if (!windows.length || windows.some(w => w.mode() !== "normal")) {
    return { error: "请打开 Chrome 普通窗口并关闭隐身窗口" };
  }

  let match;
  for (const win of windows) {
    for (const tab of win.tabs()) {
      if (tab.url() !== r.url) continue;
      if (match) return { error: "Chrome 有多个同地址标签页，请只保留一个" };
      match = { win, tab };
    }
  }

  let opened = false;
  if (!match) {
    if (r.op !== "open" || r.allowOpen === false) return changed;
    if (windows.length !== 1) return { error: "Chrome 有多个窗口，请在目标窗口手动打开准确的链接" };
    const win = windows[0];
    win.tabs.push(chrome.Tab({ url: r.url }));
    opened = true;
    let matches = win.tabs().filter(tab => tab.url() === r.url);
    // Chrome can return the new tab while the URL still reads about:blank.
    // Wait only for the one navigation already requested.
    for (let i = 0; r.site === "yunxiao" && !matches.length && i < 10; i++) {
      delay(0.15);
      matches = win.tabs().filter(tab => tab.url() === r.url);
    }
    if (matches.length !== 1) return { error: "未能确认新标签页，请核对 Chrome 已打开的页面" };
    match = { win, tab: matches[0] };
  }

  // Keep the Chrome object specifiers returned by the enumeration, never
  // the active tab or a positional index that could now refer to a neighbor.
  const tab = [pid, match.win.id(), match.tab.id()].join("/");
  if (!binding.test(tab) || match.tab.url() !== r.url) return changed;
  if (r.op === "open") return { tab, opened };
  if (tab !== r.tab) return changed;
  if ((r.op === "select" || r.op === "grid") && match.win.activeTab().id() !== match.tab.id()) {
    return { error: "请先在 Chrome 窗口选中目标表格标签，再核对填写内容" };
  }
  if (r.op === "select" && (nativeInteger($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) !== pid
      || windows[0].id() !== match.win.id())) return changed;

  // Also check the committed URL inside the renderer, after Apple event delivery.
  const javascript = "location.href === " + JSON.stringify(r.url) + " && (\n" + r.code + "\n)";
  const loading = r.site === "yunxiao" && r.op === "read"
    ? 'location.href === "about:blank" ? JSON.stringify({wait:true}) : ' : "";
  const result = match.tab.execute({ javascript: loading + javascript });
  if (typeof result !== "string" || match.tab.url() !== r.url) return changed;
  return { tab, result };
}

function run() {
  let r;
  try {
    r = request();
  } catch (_) {}
  if (!r) return JSON.stringify({ error: "浏览器请求无效，请检查链接与操作" });
  try {
    return JSON.stringify(dispatch(r));
  } catch (err) {
    // Apple event errors can contain page contents. Never echo them or retry.
    if (err.number === -1743 || err.number === -1744) {
      return JSON.stringify({ error: "请在系统设置 → 隐私与安全性 → 自动化中允许控制 Google Chrome" });
    }
    return JSON.stringify({ error: "请核对 Chrome 页面及「显示 → 开发者 → 允许来自 Apple 事件的 JavaScript」权限" });
  }
}
