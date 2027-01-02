import { invoke } from "@tauri-apps/api/core";

export const browserLabels = { chrome: "Chrome", edge: "Edge", qq: "QQ 浏览器" } as const;
export type Browser = keyof typeof browserLabels;
export interface BrowserStatus {
  browser: Browser;
  installed: boolean;
  prepared: boolean;
  recoveryFailed: boolean;
  profileMismatch?: boolean;
  installPath: string | null;
  connectedVersion: string | null;
  preparedVersion?: string | null;
  updatingBlocked?: boolean;
}
export interface ExtensionStatus { version: string; browsers: BrowserStatus[] }

function isVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(value);
}

export function newerThan(value: string | null | undefined, bundled: string) {
  if (!value) return false;
  const a = value.split(".").map(Number), b = bundled.split(".").map(Number);
  for (let i = 0; i < 4; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff > 0;
  }
  return false;
}

function isInstallPath(value: unknown, browser: string): value is string {
  if (typeof value !== "string" || /[\u0000-\u001f]/.test(value)) return false;
  const path = value.replaceAll("\\", "/");
  return /^(?:[A-Za-z]:)?\//.test(path) && path.endsWith(browser === "qq" ? "/TodoList.crx" : browser === "chrome" ? "/TodoList.zip" : "/TodoList");
}

function isBrowserStatus(value: unknown): value is BrowserStatus {
  return !!value && typeof value === "object"
    && "browser" in value && typeof value.browser === "string" && Object.hasOwn(browserLabels, value.browser)
    && "installed" in value && typeof value.installed === "boolean"
    && "prepared" in value && typeof value.prepared === "boolean"
    && "recoveryFailed" in value && typeof value.recoveryFailed === "boolean" && (!value.recoveryFailed || value.prepared)
    && (!("profileMismatch" in value) || typeof value.profileMismatch === "boolean")
    && "installPath" in value && (value.installPath === null ? !value.prepared || value.recoveryFailed
      : value.prepared && isInstallPath(value.installPath, value.browser))
    && "connectedVersion" in value && (value.connectedVersion === null
      || (value.prepared && !value.recoveryFailed && isVersion(value.connectedVersion)));
}

export async function readExtensionStatus(): Promise<ExtensionStatus> {
  const result = await invoke<unknown>("browser_extension_status");
  if (!result || typeof result !== "object" || !("version" in result) || !isVersion(result.version)
    || !("browsers" in result) || !Array.isArray(result.browsers) || !result.browsers.every(isBrowserStatus)
    || result.browsers.length !== Object.keys(browserLabels).length
    || new Set(result.browsers.map(item => item.browser)).size !== result.browsers.length)
    throw Error("扩展状态无效");
  return { version: result.version, browsers: result.browsers };
}

export async function prepareExtension(browser: Browser) {
  const path = await invoke<unknown>("browser_extension_prepare", { browser });
  if (!isInstallPath(path, browser)) throw Error("扩展路径无效");
}
