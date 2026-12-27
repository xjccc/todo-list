import { fillField, parseDraft } from "./prefill.js";

const part = id => document.getElementById(id);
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
    if (!Number.isInteger(tab?.id) || tab.url !== draft.url) {
      status.textContent = "当前页面与草稿网址不一致，未填写。";
      return;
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
