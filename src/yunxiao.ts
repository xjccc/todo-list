import { invoke } from "@tauri-apps/api/core";
import { refreshBrowser, type YunxiaoBrowser } from "./yunxiaoBrowser";
import { validCalendarDate } from "./tasks";

export interface BugLink {
  taskId: string;
  number: string;
  title: string;
  url: string;
  status: string;
  detail: string;
}
export type BugVia = "chrome" | "api";
export interface BugPreview {
  via: BugVia;
  opened?: boolean;
  blocked?: string | null;
  effortMinutes?: number | null;
  pasteWorklog?: boolean;
  token: string;
  title: string;
  number: string;
  status: string;
  startStatus: string;
  doneStatus: string;
  plannedStart?: string | null;
  plannedFinish?: string | null;
}
export interface BugStart {
  token: string;
  operationId: string;
  id: string;
  day: string;
}

// Reject alternate hosts, ports, credentials, escaped paths and query strings.
function workItemType(value: string) {
  const match = /^https:\/\/devops\.aliyun\.com\/projex\/project\/[a-zA-Z0-9_-]{1,128}\/(bug|task|req)\/[a-zA-Z0-9_-]{1,128}$/.exec(value);
  if (!match) return;
  return match[1] === "task" ? "任务" : match[1] === "req" ? "需求" : "缺陷";
}

// Requirements have their own status workflow. Only explicit manual edits
// accept their links. Pasting must never enroll them in task/bug sync.
export function isYunxiaoEditUrl(value: string) {
  return workItemType(value) !== undefined;
}

export function yunxiaoType(value: string) {
  const kind = workItemType(value);
  return kind === "需求" ? undefined : kind;
}

export function isBugUrl(value: string) {
  return yunxiaoType(value) !== undefined;
}

// Only an intentional full-link paste can authorize automatic linking. Draft restoration and
// inserting a URL into other text must never contact the browser.
export function takeBugPaste(event: ClipboardEvent) {
  const input = event.currentTarget;
  if (!navigator.platform.startsWith("Mac") || !event.isTrusted || event.defaultPrevented
      || !event.cancelable || document.visibilityState !== "visible" || !document.hasFocus()
      || !(input instanceof HTMLInputElement) || input !== document.activeElement
      || input.disabled || input.readOnly || input.selectionStart === null || input.selectionEnd === null
      || input.value.slice(0, input.selectionStart).trim() || input.value.slice(input.selectionEnd).trim()) return;
  const url = event.clipboardData?.getData("text/plain").trim();
  if (!url || !isBugUrl(url)) return;
  event.preventDefault();
  return { url, browser: refreshBrowser() };
}

function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function optionalDate(value: unknown) {
  return value == null || (typeof value === "string" && validCalendarDate(value));
}

export function isBugLink(value: unknown): value is BugLink {
  return !!value && typeof value === "object"
    && "taskId" in value && text(value.taskId) && "number" in value && text(value.number)
    && "title" in value && text(value.title) && "url" in value && text(value.url) && isBugUrl(value.url)
    && "status" in value && text(value.status) && "detail" in value && typeof value.detail === "string";
}

function isPreview(value: unknown, via: BugVia): value is BugPreview {
  if (!value || typeof value !== "object" || !("via" in value) || value.via !== via || !("token" in value)) return false;
  if ("windows" in value || "requestId" in value || "partial" in value) return false;
  if ("opened" in value && (via !== "chrome" || typeof value.opened !== "boolean")) return false;
  const blocked = "blocked" in value ? value.blocked : null;
  const effort = "effortMinutes" in value ? value.effortMinutes : null;
  if (effort != null && (typeof effort !== "number" || !Number.isSafeInteger(effort) || effort < 0)) return false;
  if ("pasteWorklog" in value && (typeof value.pasteWorklog !== "boolean" || via !== "chrome"
    || (value.pasteWorklog && (effort == null || blocked != null)))) return false;
  if (blocked != null) {
    if (via !== "chrome" || !text(blocked) || value.token !== "") return false;
  } else if (!text(value.token) || !/^[0-9a-f]{32}$/.test(value.token)) {
    return false;
  }
  return "title" in value && text(value.title) && "number" in value && text(value.number)
    && "status" in value && text(value.status) && "startStatus" in value && text(value.startStatus)
    && "doneStatus" in value && text(value.doneStatus)
    && (!("plannedStart" in value) || optionalDate(value.plannedStart))
    && (!("plannedFinish" in value) || optionalDate(value.plannedFinish));
}

interface ChromeWindow {
  instance: number;
  position: number;
  tabs: number;
  tabIndex?: number;
  active: boolean;
  project: boolean;
}

export interface WindowPrompt {
  requestId: number;
  windows: ChromeWindow[];
  partial?: boolean;
}

export interface WindowChoice {
  requestId: number;
  index: number;
  existingTab: boolean;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isChromeWindow(item: unknown): item is ChromeWindow {
  return !!item && typeof item === "object" && "instance" in item && positive(item.instance)
    && "position" in item && positive(item.position) && "tabs" in item && positive(item.tabs)
    && (!("tabIndex" in item) || (positive(item.tabIndex) && item.tabIndex <= item.tabs))
    && "active" in item && typeof item.active === "boolean"
    && "project" in item && typeof item.project === "boolean";
}

function isWindowPrompt(value: unknown): value is WindowPrompt {
  if (!value || typeof value !== "object" || "token" in value || "via" in value || "opened" in value
      || !("requestId" in value) || !positive(value.requestId) || !("windows" in value)) return false;
  const partial = "partial" in value ? value.partial : false;
  const options = value.windows;
  if (typeof partial !== "boolean" || !Array.isArray(options) || options.length < (partial ? 1 : 2)
      || options.length > 64 || !options.every(isChromeWindow)) return false;
  // Incomplete scans may only offer verified tabs, never a destination for a new one.
  const choosingTab = options[0].tabIndex !== undefined;
  if (partial && !choosingTab) return false;
  const seen = new Map<string, { tabs: number; active: boolean; indices: Set<number> }>();
  for (const item of options) {
    if ((item.tabIndex !== undefined) !== choosingTab) return false;
    const key = `${item.instance}/${item.position}`;
    const win = seen.get(key) ?? { tabs: item.tabs, active: false, indices: new Set<number>() };
    const index = item.tabIndex ?? 0;
    if (item.tabs !== win.tabs || (win.active && item.active) || win.indices.has(index)) return false;
    win.active ||= item.active;
    win.indices.add(index);
    seen.set(key, win);
  }
  return true;
}

type BugFlow = "manual" | "mainPaste" | "quickPaste";

export async function previewBug(url: string, via: BugVia, browser: YunxiaoBrowser | null, choice?: WindowChoice, flow: BugFlow = "manual") {
  const type = yunxiaoType(url);
  if (!type) throw "请粘贴完整的云效任务或缺陷地址。";
  if (flow !== "manual" && via !== "chrome") throw "粘贴联动仅支持浏览器。";
  if (via === "chrome" && !browser) throw "请先选择云效浏览器。";
  const target = {
    ...(choice && { windowChoice: { requestId: choice.requestId, index: choice.index } }),
    ...(via === "chrome" && browser !== "chrome" && { browser }),
  };
  const result = flow === "mainPaste"
    ? await invoke<unknown>("main_yunxiao_preview", { url, ...target })
    : await invoke<unknown>("quick_yunxiao_preview", { url, via, ...target, ...(flow === "quickPaste" && { paste: true }) });
  if (via === "chrome" && !choice && isWindowPrompt(result)) return result;
  if (!isPreview(result, via) || (choice?.existingTab && (result.opened !== false || !result.blocked))) {
    throw `云效${type}信息不完整，请重新读取。`;
  }
  if (flow === "manual" && result.pasteWorklog !== undefined) throw "云效授权范围异常，请重新读取。";
  if (result.blocked) return result;
  const validStart = result.startStatus === "处理中" || (type === "任务" && result.startStatus === "进行中");
  const incompletePaste = flow !== "manual" && (typeof result.opened !== "boolean" || typeof result.pasteWorklog !== "boolean"
    || !("plannedStart" in result) || !("plannedFinish" in result));
  if (!validStart || result.doneStatus !== "已完成" || result.status === result.doneStatus || incompletePaste) {
    throw `未能核对${type}状态、日期或来源，本次未联动。`;
  }
  return result;
}

export async function startBug(request: BugStart, main = false) {
  const receipt = await invoke<unknown>(main ? "main_yunxiao_start" : "quick_yunxiao_start", { ...request });
  if (receipt != null) throw Error("云效联动回执异常");
}
export const unlinkBug = ({ taskId, url }: BugLink) => invoke<void>("automation_unlink_bug", { taskId, url });
