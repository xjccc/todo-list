import { invoke } from "@tauri-apps/api/core";
import { isDesktop, isFeishuEdit, type ActionKind, type Step } from "./automation";

export interface Plugins { desktop: boolean; session: boolean; feishu: boolean }
export const pluginLabels = {
  desktop: "桌面操作",
  session: "新建会话",
  feishu: "飞书表格",
} as const;

export function pluginFor(kind: ActionKind): keyof Plugins | undefined {
  if (isDesktop(kind)) return "desktop";
  if (kind === "session") return "session";
  if (isFeishuEdit(kind) || kind === "feishuTable" || kind === "feishuDocument") return "feishu";
}

export function pluginIssue(plugins: Plugins | undefined, steps: readonly Step[]) {
  for (const step of steps) {
    const key = pluginFor(step.kind);
    if (!key) continue;
    if (!plugins) return "暂时无法核对插件，请返回「插件」刷新。";
    if (!plugins[key]) return "「" + pluginLabels[key] + "」已停用，请在「插件」中启用。";
  }
  return "";
}

function valid(value: unknown): value is Plugins {
  return !!value && typeof value === "object"
    && "desktop" in value && typeof value.desktop === "boolean"
    && "session" in value && typeof value.session === "boolean"
    && "feishu" in value && typeof value.feishu === "boolean";
}

// A missing IPC must not enable plugins or prevent editing unrelated rules.
export async function readPlugins(): Promise<Plugins | undefined> {
  try {
    const result = await invoke<unknown>("automation_plugins");
    if (valid(result)) return result;
  } catch { /* Status is shown only for affected operations. */ }
}

export async function setPlugins(expected: Plugins, plugins: Plugins) {
  const result = await invoke<unknown>("automation_set_plugins", { expected, plugins });
  if (!valid(result) || result.desktop !== plugins.desktop || result.session !== plugins.session || result.feishu !== plugins.feishu)
    throw "无法确认插件设置，请刷新后核对。";
}
