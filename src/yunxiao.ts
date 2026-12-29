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
export interface BugPreview {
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

function isPreview(value: unknown): value is BugPreview {
  return !!value && typeof value === "object"
    && "token" in value && text(value.token) && /^[0-9a-f]{32}$/.test(value.token)
    && "title" in value && text(value.title) && "number" in value && text(value.number)
    && "status" in value && text(value.status) && "startStatus" in value && text(value.startStatus)
    && "doneStatus" in value && text(value.doneStatus)
    && (!("plannedStart" in value) || optionalDate(value.plannedStart))
    && (!("plannedFinish" in value) || optionalDate(value.plannedFinish));
}

export async function previewBug(url: string) {
  if (!isBugUrl(url)) throw "请粘贴完整的云效缺陷地址。";
  const result = await invoke<unknown>("quick_yunxiao_preview", { url });
  if (!isPreview(result)) throw "云效缺陷信息不完整，请重新读取。";
  return result;
}

export const startBug = (request: BugStart) => invoke<void>("quick_yunxiao_start", { ...request });
export const unlinkBug = ({ taskId, url }: BugLink) => invoke<void>("automation_unlink_bug", { taskId, url });
