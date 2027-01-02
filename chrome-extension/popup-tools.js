// Available only in Chrome's desktop-generated bundle. Never enumerate
// open tabs or inspect a document merely because the popup was opened.
const part = id => document.getElementById(id);
const send = (type, options) => chrome.runtime.sendMessage({ channel:"website", type, ...options });

export function websiteOrigin(value) {
  const raw = value.trim();
  if (!raw || raw.length > 2048 || /[\s\\*@{}\u0000-\u001f]/u.test(raw)) return;
  try {
    const url = new URL(/^https:\/\//i.test(raw) ? raw : "https://" + raw);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash
      || url.href.includes("?") || url.href.includes("#") || !host.includes(".") || host.length > 253
      || !/[a-z]$/.test(host) || /\.(localhost|local|lan|home|internal|test|invalid|onion|arpa)$/.test(host)
      || host.split(".").some(s => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(s))) return;
    return url.origin;
  } catch { return; }
}

function manageSites() {
  const form = part("site-form");
  const input = part("site-address"), mode = part("site-mode"), note = part("site-note");
  const next = part("site-next"), back = part("site-back");
  let pending, busy = false, delay;
  function reset(message) {
    clearTimeout(delay);
    input.disabled = mode.disabled = next.disabled = false;
    back.hidden = true;
    pending = undefined;
    next.textContent = "核对网站";
    note.textContent = message;
  }
  back.addEventListener("click", () => {
    if (busy || !pending) return;
    void send("release", pending).catch(() => {});
    reset("");
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || next.disabled) return;
    const origin = websiteOrigin(input.value);
    if (!origin) {
      note.textContent = "请输入单个 HTTPS 网站，不含账号、参数、通配符或特殊端口。";
      return;
    }
    busy = next.disabled = back.disabled = true;
    const reservation = pending;
    try {
      if (!reservation) {
        const policy = mode.value;
        input.disabled = mode.disabled = true;
        const result = await send("reserveSite", {origin});
        if (!result || !/^[a-f0-9]{32}$/.test(result.id)) return reset("未能准备授权，请在任务结束后再试。");
        pending = {origin, mode:policy, id:result.id};
        note.textContent = origin + " · " + mode.selectedOptions[0].textContent + "。适用于此域名的所有路径，不包含其他子域名。";
        next.textContent = policy === "deny" ? "确认禁止" : "确认授权";
        back.hidden = false;
        delay = setTimeout(() => { next.disabled = false; }, 550);
        return;
      }
      let committed = false;
      try {
        // A second user gesture is essential for the native Chrome prompt.
        if (reservation.mode !== "deny" &&
            !await chrome.permissions.request({origins:[reservation.origin + "/*"]}))
          return reset("未获授权。");
        committed = await send("site", reservation) === true;
        if (!committed) return reset("网站权限未确认，请重新核对。");
        input.value = "";
        mode.value = "read";
        reset("已保存 " + reservation.origin + "。");
      } finally {
        if (!committed) await send("release", reservation).catch(() => {});
      }
    } catch { reset("请核对扩展和 Chrome 的网站权限。"); }
    finally {
      busy = back.disabled = false;
      if (!pending) next.disabled = false;
    }
  });
}

// This function is serialized into the isolated world of the explicitly
// selected page. Never collect form values, hidden text, or navigation state.
export function readExcerpt(url, selected) {
  if (window !== top || location.href !== url || document.visibilityState !== "visible" || document.prerendering) return;
  const exclude = "script,style,template,noscript,textarea,select,option,input,[contenteditable],[role=textbox],[hidden],[inert],[aria-hidden=true]";
  const restricted = /密码|口令|私钥|验证码|校验码|verification[ _-]?code|one[ _-]?time[ _-]?code|\botp\b|助记词|信用卡|银行卡|身份证|密钥|password|passwd|secret|token|api[ _-]?key|private key|bearer\s|ghp_|sk-[\da-z]{12,}|[?&#](ticket|session|auth|sig|code|key)=/i;
  const visible = element => element && !element.closest(exclude) &&
    element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && element.getClientRects().length;
  if (Array.from(document.querySelectorAll("input[type=password],input[autocomplete=one-time-code]"))
      .some(el => el.getClientRects().length)) return;
  const selection = selected && getSelection();
  if (selected && (!selection || selection.isCollapsed || selection.rangeCount !== 1)) return;
  const range = selection && selection.getRangeAt(0);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  // A selection can omit the "verification code" label in a sibling
  // node. Inspect the containing line/paragraph before clipping the range.
  const sensitive = new WeakMap();
  function restrictedContext(element) {
    const block = element.closest("p,li,dl,tr,section,div,pre,blockquote,label,article,main,h1,h2,h3,h4,h5,h6") || document.body;
    if (!sensitive.has(block)) {
      const label = block.previousElementSibling?.textContent || "";
      const content = (label.length <= 160 ? label + "\n" : "") + block.textContent;
      sensitive.set(block, content.length > 64000 || restricted.test(content));
    }
    return sensitive.get(block);
  }
  const lines = [];
  let length = 0;
  for (let i=0; i<12000 && length<4000; i++) {
    const node = walker.nextNode();
    if (!node) break;
    if ((range && !range.intersectsNode(node)) || !visible(node.parentElement) || restrictedContext(node.parentElement)) continue;
    const start = range && range.startContainer === node ? range.startOffset : 0;
    const end = range && range.endContainer === node ? range.endOffset : node.length;
    const line = node.data.slice(start, Math.min(start+8000, end)).replace(/\s+/gu, " ").trim();
    if (!line || restricted.test(line)) continue;
    lines.push(line);
    length += line.length + 1;
  }
  return Array.from(lines.join("\n")).slice(0,4000).join("");
}

function references() {
  const preview = part("excerpt-preview"), note = part("excerpt-note");
  const choices = part("excerpt-choices"), text = part("excerpt-text");
  const submit = part("excerpt-send");
  let target, busy = false, lock;
  function reset(message) {
    clearTimeout(lock);
    target = undefined;
    preview.hidden = true;
    choices.hidden = false;
    text.value = "";
    note.textContent = message;
  }
  async function page() {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (tab?.incognito || !Number.isInteger(tab?.id) || tab.pendingUrl || !tab.url) return;
    const url = new URL(tab.url);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !websiteOrigin(url.origin)) return;
    const state = await send("status");
    if (!state?.sites || ["deny", "temporary"].includes(state.sites[url.origin])) return;
    return { id:tab.id, url:tab.url, origin:url.origin };
  }
  async function collect(selection) {
    if (busy) return;
    busy = true;
    try {
      const tab = await page();
      if (!tab) return reset("请在允许访问的普通 HTTPS 页面中使用。");
      const [result] = await chrome.scripting.executeScript({
        target:{tabId:tab.id},func:readExcerpt,args:[tab.url,selection],
      });
      if (result?.frameId !== 0 || !result.documentId || !result.result)
        return reset(selection ? "请先在正文中选择普通文字。" : "没有可引用的普通正文。");
      target = {...tab, documentId:result.documentId};
      choices.hidden = true;
      submit.disabled = true;
      lock = setTimeout(() => { submit.disabled = false; }, 550);
      preview.hidden = false;
      text.value = result.result;
      note.textContent = tab.origin + " · 仅发送下方内容到本机，可先删减。";
    } catch { reset("无法读取，请核对当前页面和访问权限。"); }
    finally { busy = false; }
  }
  part("excerpt-page").onclick = () => collect(false);
  part("excerpt-selection").onclick = () => collect(true);
  part("excerpt-clear").onclick = () => { if (!busy) reset(""); };
  submit.onclick = async () => {
    if (!target || submit.disabled || busy || !text.value.trim()) return;
    busy = true;
    preview.inert = true;
    try {
      const tab = await page();
      if (!tab || tab.id !== target.id || tab.url !== target.url) return reset("原页面已变化，请重新选择。");
      const [check] = await chrome.scripting.executeScript({
        target:{tabId:tab.id,documentIds:[target.documentId]},
        func:url => location.href === url && document.visibilityState === "visible",args:[tab.url],
      });
      if (!check?.result || check.documentId !== target.documentId) return reset("页面已更新，请重新引用。");
      const ok = await chrome.runtime.sendMessage({channel:"reference",origin:tab.origin,text:text.value.trim()});
      if (ok !== true) {
        note.textContent = "未确认接收。请核对本机连接、站点和敏感内容。";
        return;
      }
      reset("已发送至本机。请在 10 分钟内到执行中心的「执行记录」取用。");
    } catch { reset("无法核实原页面或接收状态，请查看执行中心。"); }
    finally { busy = false; preview.inert = false; }
  };
}

if (globalThis.chrome?.runtime?.getManifest?.().optional_host_permissions?.includes("https://*/*")) {
  part("tools").hidden = false;
  part("build").textContent = "v" + chrome.runtime.getManifest().version;
  manageSites();
  references();
}
