// This is an untrusted, manually pasted payload, never a script or selector.
export function parseDraft(raw) {
  if (raw.length > 24000) return null;
  try {
    const data = JSON.parse(raw);
    if (data?.type !== "todo-list.prefill.v1" || Object.keys(data).length !== 4) return null;
    const { url, field, text } = data;
    if (typeof url !== "string" || url.length > 4096
        || typeof field !== "string" || !field || [...field].length > 128
        || /[\s\p{Cc}]/u.test(field)
        || typeof text !== "string" || !text.trim() || text.includes("\0") || [...text].length > 2000) {
      return null;
    }
    const target = new URL(url);
    if (target.protocol !== "https:" || target.username || target.password || target.href !== url) return null;
    return { url, field, text };
  } catch {
    return null;
  }
}

// Chrome serializes this function into the main frame's isolated world.
// Keep it self-contained and check the address again after tab selection.
export function fillField({ url, field, text }) {
  if (location.href !== url) return "页面已切换，请回到草稿指定的页面。";
  const matches = [...document.querySelectorAll("input, textarea")]
    .filter(el => el.id === field || el.name === field);
  if (matches.length !== 1) return "没有找到唯一匹配的文本框，请核对字段和页面。";
  const el = matches[0];
  const singleLine = el instanceof HTMLInputElement;
  if ((singleLine && el.type !== "text") || /\b(password|one-time-code|username|cc-)/i.test(el.autocomplete)
      || el.matches(":disabled, :read-only") || el.closest("[inert], [aria-hidden=true]")
      || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      || !el.offsetWidth || !el.offsetHeight) {
    return "只支持可见、可编辑的普通文本框。";
  }
  if (el.value !== "") return "该字段已有内容，未覆盖。";
  const value = text.replace(/\r\n?/g, "\n");
  if (singleLine && value.includes("\n")) return "单行文本框不能填写多行内容。";
  if (el.maxLength >= 0 && value.length > el.maxLength) return "正文超出网页字数限制，未填写。";
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (!el.isConnected || el.value !== value) return "网页已调整内容，请回到页面核对。";
  return "已预填，请回到页面检查并自行提交。";
}
