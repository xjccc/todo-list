import { invoke } from "@tauri-apps/api/core";
export interface ShortcutConfig {
  enabled: boolean;
  key: string;
}
export interface ShortcutStatus {
  supported: boolean;
  modifier: string;
  config: ShortcutConfig;
  active: boolean;
  warning: string | null;
}
export interface QuickEntryRequest {
  operationId: string;
  id: string;
  day: string;
  title: string;
}
export const shortcutKeys = ["Space", ...Array.from("ABCDEFGHIJKLMNOPRSTUVWXYZ"), "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
export const shortcutApi = {
  revision: () => invoke<number>("quick_entry_revision"),
  status: () => invoke<ShortcutStatus>("shortcut_status"),
  save: (enabled: boolean, key: string) => invoke<ShortcutStatus>("save_shortcut", { enabled, key }),
  submit: (request: QuickEntryRequest) => invoke<void>("quick_entry_submit", { ...request }),
  hide: (pendingReceipt: boolean) => invoke<void>("hide_quick_entry",{pendingReceipt}),
};
