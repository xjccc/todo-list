import type { ActionKind, Step } from "./automation";

export const browserActions = [
  { value: "read", label: "读取网页" },
  { value: "readBatch", label: "同站连续读取" },
  { value: "search", label: "站内搜索" },
  { value: "fill", label: "预填文本" },
  { value: "click", label: "点击按钮或链接" },
] as const;

export function browserActionLabel(field: string) {
  return browserActions.find(item => item.value === field)?.label;
}

const privateValue = /密码|口令|私钥|验证码|校验码|verification[ _-]?code|one[ _-]?time[ _-]?code|\botp\b|助记词|信用卡|密钥|password|passwd|secret|token|api[ _-]?key|private key|bearer\s|ghp_|sk-[\da-z]{12,}/i;
const controls = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u;
const credential = /auth|credential|session|signature|ticket|(?:^|[-_.])(key|code|jwt|cookie|sig|otp|pin)(?:$|[-_.])/i;
const riskyButton = /发送|删除|付款|支付|下单|提交|转账|授权|登录|注销|移除|购买|submit|send|delete|buy|pay|transfer/i;
const riskyAction = /(?:^|[\/.\-_])(logout|signout|sign-off|log-out|sign-out|delete|remove|destroy|cancel|unsubscribe|confirm|send|submit|pay|purchase|transfer|checkout|authorize|revoke|buy|支付|删除|发送|提交|注销|付款|转账|购买|退出|授权)(?:$|[\/.\-_])/i;

function parameters(url: URL) {
  const fragment = url.hash.slice(1);
  return [url.searchParams, new URLSearchParams(fragment.slice(fragment.indexOf("?") + 1))];
}

function hasCredentials(url: URL) {
  if (url.username || url.password) return true;
  for (const params of parameters(url))
    for (const [key, value] of params)
      if (credential.test(key) || privateValue.test(key) || privateValue.test(value)) return true;
  return false;
}

function triggersAction(url: URL) {
  if (riskyAction.test(decodeURIComponent(url.pathname))
    || riskyAction.test(decodeURIComponent(url.hash.slice(1)).split("?")[0])) return true;
  for (const params of parameters(url))
    for (const [key, value] of params)
      if (riskyAction.test(key) || (/^(action|do|cmd|op|operation|method)$/i.test(key) && riskyAction.test(value))) return true;
  return false;
}

export function hasPrivateWebPrompt(text: string) {
  for (let pass = 0; pass <= 2; pass++) {
    if (privateValue.test(text) || /[\u2028-\u202e\u2066-\u2069]/u.test(text)
      || /:\/\/[^\s/?#]*@/i.test(text)) return true;
    for (const part of text.split(/[?#&;？＆]/)) {
      const separator = part.indexOf("=");
      if (separator >= 0 && credential.test(part.slice(0,separator).trim())) return true;
    }
    if (!/%[\da-f]{2}/i.test(text)) return false;
    if (pass === 2) return true;
    try { text = decodeURIComponent(text.replace(/%(?![\da-f]{2})/gi, "%25")); }
    catch { return true; }
  }
  return false;
}

// Reject obvious unsafe inputs before preview. The desktop and extension
// independently validate target, document identity and website permissions.
function safeAddress(address: string) {
  if (typeof address !== "string" || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/.test(address)
    || /[\s\\{}]/u.test(address) || controls.test(address) || new TextEncoder().encode(address).length > 2048)
    return false;
  try {
    const url = new URL(address);
    const host = url.hostname;
    if (url.port || url.href.length > 2048 || !host.includes(".") || host.length > 253
      || !/[a-z]$/.test(host) || /\.(localhost|local|lan|home|internal|test|invalid|onion|arpa)$/.test(host)
      || host.split(".").some(label => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return false;
    return !hasPrivateWebPrompt(address) && !hasCredentials(url) && !triggersAction(url);
  } catch { return false; }
}

export function browserStepIssue(step: Step, previous?: ActionKind) {
  if (step.kind !== "browser") return "";
  if (!browserActionLabel(step.field) || step.confirm !== true || step.via !== undefined
    || step.source !== undefined || step.sourceIds !== undefined || step.material || step.app
    || step.projectId || step.typeId || step.assignee || step.pipelineId || step.repo || step.tag)
    return "请重新选择浏览器操作并核对参数";
  if (!safeAddress(step.url)) return "请填写使用默认端口的公网 HTTPS 地址，不能含有凭证或触发退出、删除等操作";
  if (step.field === "readBatch") {
    const issue = "请另填 1 至 3 个不同的同站 HTTPS 地址，每行一个，合计不超过 1000 字节";
    if (step.target !== "" || typeof step.text !== "string" || privateValue.test(step.text)) return issue;
    const others = step.text.split("\n");
    if (others.length > 3 || !others.every(safeAddress)) return issue;
    const urls = [step.url, ...others].map(address => new URL(address));
    if (urls.some(page => page.origin !== urls[0].origin) || new Set(urls.map(page => page.href)).size !== urls.length
      || urls.slice(1).map(page => page.href).join("\n").length > 1000
      || new TextEncoder().encode(step.text).length > 1000) return issue;
    return "";
  }
  const target = step.target;
  if (typeof target !== "string" || target !== target.trim() || Array.from(target).length > 100
    || controls.test(target) || privateValue.test(target) || /[{}]/.test(target))
    return "请输入不含变量或敏感信息的控件名称，最多 100 字";
  if (!target && (step.field === "click" || step.field === "fill")) return "请填写页面上的确切控件名称";
  if (step.field === "click" && riskyButton.test(target)) return "该控件可能执行敏感操作，请手动核对并处理";
  if (step.field === "read" || step.field === "click")
    return step.text === "" ? "" : "此操作无需填写内容";
  if (typeof step.text !== "string" || !step.text.trim() || Array.from(step.text).length > 1000
    || controls.test(step.field === "fill" ? step.text.replaceAll("\n", "") : step.text) || privateValue.test(step.text))
    return "请填写 1 至 1000 字的普通文本，不要包含敏感信息";
  if (/[{}]/.test(step.text.replace(/\{\{(?:待办\.标题|上一步\.结果)\}\}/g, "")))
    return "仅支持待办标题或上一步结果";
  if (step.text.includes("{{上一步.结果}}") && (!previous || previous === "appRead"))
    return "请核对上一步结果来源，不能直接使用应用控件原文";
  return "";
}
