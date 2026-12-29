// osascript -l JavaScript. Only Rust supplies the page expression, via stdin.
ObjC.import("Foundation");
ObjC.import("AppKit");

const pageURL = /^https:\/\/[a-z0-9-]{1,128}\.feishu\.cn\/wiki\/[A-Za-z0-9_-]{1,128}$/;
const binding = /^[1-9]\d*\/[1-9]\d*\/[1-9]\d*$/;
const changed = { error: "Chrome 窗口、标签页或地址已变化，请重新核对" };

function request() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const text = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
  const r = JSON.parse(ObjC.unwrap(text));
  if (!r || typeof r.url !== "string" || !pageURL.test(r.url)) return null;
  if (r.op === "open") {
    if (r.allowOpen !== undefined && typeof r.allowOpen !== "boolean") return null;
    return r.tab == null && r.code == null ? r : null;
  }
  if ((r.op === "read" || r.op === "write" || r.op === "select" || r.op === "grid") && typeof r.tab === "string" && binding.test(r.tab)
      && typeof r.code === "string" && r.code.trim()) return r;
  return null;
}

function dispatch(r) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.google.Chrome");
  if (apps.count !== 1) return { error: "请仅运行一个已登录飞书的 Google Chrome" };
  const pid = apps.objectAtIndex(0).processIdentifier;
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
    if (windows.length !== 1) return { error: "Chrome 有多个窗口，请在目标窗口手动打开准确的飞书链接" };
    const win = windows[0];
    win.tabs.push(chrome.Tab({ url: r.url }));
    opened = true;
    const matches = win.tabs().filter(tab => tab.url() === r.url);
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
  if (r.op === "select" && ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== pid
      || windows[0].id() !== match.win.id())) return changed;

  // Also check the committed URL inside the renderer, after Apple event delivery.
  const javascript = "location.href === " + JSON.stringify(r.url) + " && (\n" + r.code + "\n)";
  const result = match.tab.execute({ javascript });
  if (typeof result !== "string" || match.tab.url() !== r.url) return changed;
  return { tab, result };
}

function run() {
  let r;
  try {
    r = request();
  } catch (_) {}
  if (!r) return JSON.stringify({ error: "飞书页面请求无效，请检查链接与操作" });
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
