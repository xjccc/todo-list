import { fillField, parseDraft } from "./prefill.js";

const part = id => document.getElementById(id);
const managed = globalThis.chrome?.runtime?.getManifest?.().optional_host_permissions?.includes("https://*/*");
const source = part("source");
const status = part("status");
const fill = part("fill");
const reset = part("reset");
let draft;

source.addEventListener("input", () => {
  draft = parseDraft(source.value);
  status.textContent = !draft && source.value ? "数据无效，请从待办清单重新复制完整预填数据。" : "";
  if (!draft) return;
  part("address").textContent = draft.url;
  part("field").textContent = draft.field;
  part("value").textContent = draft.text;
  source.value = "";
  part("paste").hidden = true;
  part("preview").hidden = false;
  fill.disabled = false;
});

reset.addEventListener("click", () => {
  draft = null;
  for (const id of ["address", "field", "value", "status"]) part(id).textContent = "";
  part("preview").hidden = true;
  part("paste").hidden = false;
  source.focus();
});

fill.addEventListener("click", async () => {
  if (!draft || fill.disabled) return;
  fill.disabled = reset.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(tab?.id) || tab.incognito || tab.pendingUrl || tab.url !== draft.url) {
      status.textContent = "当前页面与草稿网址不一致，未填写。";
      return;
    }
    if (managed) {
      const state = await chrome.runtime.sendMessage({channel:"website",type:"status"});
      if (!state?.sites || ["deny", "temporary"].includes(state.sites[new URL(tab.url).origin])) {
        status.textContent = "无法确认本站访问权限或本站已禁止，未填写。";
        return;
      }
    }
    const [reply] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func: fillField, args: [draft],
    });
    status.textContent = reply?.result || "未收到结果，请回到页面核对。";
  } catch {
    status.textContent = "无法确认填写结果，请检查页面内容及扩展权限。";
  } finally {
    reset.disabled = false;
  }
});

// Only desktop-generated Chrome packages have a website task worker. Keep
// local prefill available even when the desktop is absent or disconnected.
if (managed) {
  source.autofocus = false;
  part("worker").hidden = false;
  part("tools").hidden = false;
  const labels = { read: "读取网页", readBatch: "同站连续读取", search: "站内搜索", click: "点击按钮或链接", fill: "预填文本" };
  const modes = { read: "始终读取", operate: "读取及操作", deny: "禁止", temporary: "临时权限待释放" };
  const send = (type, options) => chrome.runtime.sendMessage({ channel: "website", type, ...options });
  let task, generation = 0, busy = false, key = "";

  const cleanup = "Chrome 网站权限尚未释放。请到「管理站点权限」撤销，或在 Chrome 中移除网站权限。";
  function render(data) {
    if (task?.id !== data.task?.id) part("warning").textContent = "";
    if (data.pendingRemoval) part("warning").textContent = cleanup;
    else if (part("warning").textContent === cleanup) part("warning").textContent = "";
    task = data.task;
    const phase = task?.phase;
    part("origin").textContent = task?.origin || "";
    part("message").textContent = phase === "permission"
      ? "请核对网站和当前 Chrome 账号，再选择访问权限。"
      : task?.message || "暂时没有后台任务。前往待办清单输入 /浏览器 开始。";
    part("activity").textContent = task?.action === "readBatch" ? labels.readBatch + " · " + task.count + " 页" : task ? labels[task.action] : "空闲";
    part("permission").hidden = phase !== "permission";
    part("pause").hidden = phase !== "running";
    part("resume").hidden = phase !== "paused";
    part("cancel").hidden = !task || phase === "done";
    const next = JSON.stringify(data.sites);
    if (next === key) return;
    key = next;
    const sites = part("sites");
    sites.replaceChildren();
    for (const [origin, mode] of Object.entries(data.sites)) {
      const entry = document.createElement("div");
      entry.className = "site";
      const label = document.createElement("span");
      label.textContent = origin + " · " + modes[mode];
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "撤销";
      remove.addEventListener("click", () => update("forget", { origin }));
      entry.append(label, remove);
      sites.append(entry);
    }
    if (!sites.childElementCount) sites.textContent = "尚未保存网站权限。";
  }
  async function refresh() {
    if (busy) return;
    const own = ++generation;
    const data = await send("status").catch(() => null);
    if (own !== generation) return;
    if (data) render(data);
    else {
      render({ sites: {} });
      part("message").textContent = "无法连接扩展后台，请重新加载扩展。";
    }
  }
  async function update(type, options) {
    if (busy) return;
    busy = true;
    generation++;
    part("worker").inert = true;
    part("warning").textContent = "";
    const request = type === "grant" && options.mode !== "deny";
    let accepted = false;
    try {
      // Chrome requires the request directly inside the user's click gesture.
      if (request) {
        const granted = await chrome.permissions.request({ origins: [options.origin + "/*"] });
        if (!granted) {
          part("warning").textContent = "未获得网站权限，不会继续。";
          return;
        }
      }
      accepted = await send(type, options);
      if (!accepted) part("warning").textContent = type === "resume"
        ? "请回到原网址，切换至另一个标签后再继续。" : "任务已变化，请重新核对。";
    } catch {
      part("warning").textContent = "无法确认结果，请查看任务状态或 Chrome 权限设置。";
    } finally {
      // A Chrome permission prompt can outlive the task or its worker.
      if (request && !accepted) await send("release", options).catch(() => {});
      busy = false;
      part("worker").inert = false;
      void refresh();
    }
  }
  for (const button of document.querySelectorAll("[data-grant]")) {
    button.addEventListener("click", () => {
      if (task?.phase === "permission") void update("grant", { id: task.id, origin: task.origin, mode: button.dataset.grant });
    });
  }
  for (const type of ["pause", "resume", "cancel"]) {
    part(type).addEventListener("click", () => { if (task) void update(type, { id: task.id }); });
  }
  void refresh();
  window.setInterval(refresh, 700);
}
