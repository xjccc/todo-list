import { invoke } from "@tauri-apps/api/core";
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
  account?: string | null;
  blocked?: string | null;
  effortMinutes?: number | null;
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
export function isBugUrl(value: string) {
  return /^https:\/\/devops\.aliyun\.com\/projex\/project\/[a-zA-Z0-9_-]{1,128}\/bug\/[a-zA-Z0-9_-]{1,128}$/.test(value);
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
  if ("windows" in value || "requestId" in value) return false;
  const blocked = "blocked" in value ? value.blocked : null;
  const account = "account" in value ? value.account : null;
  const effort = "effortMinutes" in value ? value.effortMinutes : null;
  if (account != null && typeof account !== "string") return false;
  if (effort != null && (typeof effort !== "number" || !Number.isSafeInteger(effort) || effort < 0)) return false;
  if (blocked != null) {
    if (via !== "chrome" || !text(blocked) || value.token !== "") return false;
  } else if (!text(value.token) || !/^[0-9a-f]{32}$/.test(value.token) || (via === "chrome" && !text(account))) {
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
  active: boolean;
  project: boolean;
}

export interface WindowPrompt {
  requestId: number;
  windows: ChromeWindow[];
}

export interface WindowChoice {
  requestId: number;
  index: number;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isChromeWindow(item: unknown): item is ChromeWindow {
  return !!item && typeof item === "object" && "instance" in item && positive(item.instance)
    && "position" in item && positive(item.position) && "tabs" in item && positive(item.tabs)
    && "active" in item && typeof item.active === "boolean"
    && "project" in item && typeof item.project === "boolean";
}

function isWindowPrompt(value: unknown): value is WindowPrompt {
  return !!value && typeof value === "object" && !("token" in value) && !("via" in value)
    && "requestId" in value && positive(value.requestId)
    && "windows" in value && Array.isArray(value.windows) && value.windows.length >= 2
    && value.windows.length <= 64 && value.windows.every(isChromeWindow);
}

export async function previewBug(url: string, via: BugVia, windowChoice?: WindowChoice) {
  if (!isBugUrl(url)) throw "请粘贴完整的云效缺陷地址。";
  const result = await invoke<unknown>("quick_yunxiao_preview", { url, via, ...(windowChoice && { windowChoice }) });
  if (via === "chrome" && !windowChoice && isWindowPrompt(result)) return result;
  if (!isPreview(result, via)) throw "云效缺陷信息不完整，请重新读取。";
  return result;
}

export const startBug = (request: BugStart) => invoke<void>("quick_yunxiao_start", { ...request });
export const unlinkBug = ({ taskId, url }: BugLink) => invoke<void>("automation_unlink_bug", { taskId, url });
