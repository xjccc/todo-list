import { invoke } from "@tauri-apps/api/core";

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
  if (!/^https:\/\/[^/@?#\s]+(?:[/?#]|$)/i.test(raw) || /[\s\\\x00-\x1f\x7f]/.test(raw)) return;
  try {
    const url = new URL(raw);
    const host = url.hostname;
    if (!host.includes(".") || host.endsWith(".") || /^[\d.]+$/.test(host)
      || /(^|\.)(?:localhost|local|internal|lan|home\.arpa|onion|devops\.aliyun\.com)$/.test(host)
      || url.port || url.username || url.password || url.href.length > 4096) return;
    return url;
  } catch { return; }
}

// Limit automatic requests to simple public pages. Other links may carry
// private share tokens or confirm one-time actions.
export function autoPreview(url: URL) {
  if (url.search || url.hash || /(^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname)) return false;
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
