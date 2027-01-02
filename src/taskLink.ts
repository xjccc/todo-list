import { invoke } from "@tauri-apps/api/core";
import { isBugUrl } from "./yunxiao";

export interface LinkPreview {
  title: string;
  description: string;
  text: string;
  author: string;
  status: string;
  price: string;
  image: string;
  icon: string;
  viaProxy?: boolean;
}

export function webLink(raw: string): URL | undefined {
  if (!/^https:\/\/[^/@?#\s]+(?:[/?#]|$)/i.test(raw) || /[\s\\\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(raw)) return;
  try {
    const url = new URL(raw);
    const host = url.hostname;
    if (!host.includes(".") || host.endsWith(".") || /^[\d.]+$/.test(host)
      || /(^|\.)(?:localhost|local|internal|lan|home\.arpa|onion|devops\.aliyun\.com)$/.test(host)
      || url.port || url.username || url.password || url.href.length > 4096) return;
    return url;
  } catch { return; }
}

// A URL being typed must not fall through to automatic AI recognition.
// These hints never authorize a request. Only a user-confirmed correction
// goes back through the strict URL validators.
function cleanEdges(raw: string) {
  return raw.replace(/^[\s\u200b]+|[\s\u200b]+$/gu, "");
}

// A partial prefix should pause AI without showing an invalid URL warning.
export function isLinkPrefix(raw: string) {
  const prefix = cleanEdges(raw).toLowerCase();
  return prefix.length > 0 && ("https".startsWith(prefix) || "www".startsWith(prefix));
}

export function looksLikeLink(raw: string) {
  return /^(?:https?\s*[:：/／]|www[.。．]|devops[.。．]aliyun[.。．]com\b|(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]|$))/i.test(cleanEdges(raw));
}

export function suggestedLink(raw: string): string | undefined {
  let candidate = cleanEdges(raw);
  if (!looksLikeLink(candidate)) return;
  candidate = candidate.replace(/^https\s*[:：]\s*[/／]\s*[/／]\s*/i, "https://");
  if (!/^https?:/i.test(candidate)) candidate = "https://" + candidate;
  if (candidate.length > 2000 || candidate === raw.trim() || /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(candidate)) return;
  if (isBugUrl(candidate) || webLink(candidate)) return candidate;
}

// Limit automatic requests to simple public pages. Other links may carry
// private share tokens or confirm one-time actions.
export function autoPreview(url: URL) {
  if (url.hostname.split(".").at(-1)?.length === 1 || url.search || url.hash || /(^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname)) return false;
  return url.pathname === "/" || /^(?:www\.)?github\.com$/.test(url.hostname)
    && /^\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+\/?$/.test(url.pathname);
}

export const readLink = (url: string, via: "public" | "chrome") =>
  invoke<LinkPreview>("quick_link_preview", { url, via });

export const openLink = (url: string) => invoke<void>("open_task_link", { url });

// Old clients and exports preserve the source in the editable, searchable title.
export function taskLink(title: string) {
  const split = title.lastIndexOf("  ");
  const url = split < 0 ? title : title.slice(split + 2);
  const parsed = webLink(url);
  if (parsed) return { url, host: parsed.hostname, title: split < 0 ? title : title.slice(0, split) };
}
