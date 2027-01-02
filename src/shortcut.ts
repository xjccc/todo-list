import { Channel, invoke } from "@tauri-apps/api/core";
import type { Deadline, NewTask, Task } from "./tasks";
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
export type QuickEntryRequest = {
  operationId: string;
  day: string;
} & (
  | { items: NewTask[] }
  | { merge: { expected: Task; item: NewTask } }
  | { id: string; title: string; dueDate: string; dueTime: string | null }
);
export interface QuickEditRequest extends Deadline {
  operationId: string;
  day: string;
  query: string;
  expected: Task;
  title: string;
  completed: boolean;
}
export const shortcutKeys = ["Space", ...Array.from("ABCDEFGHIJKLMNOPRSTUVWXYZ"), "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
export const shortcutApi = {
  cycleStatus: (onCycle: () => void) => invoke<ShortcutStatus>("shortcut_status", { cycle: true, onCycle: new Channel<null>(onCycle) }),
  readCycle: () => invoke<ShortcutStatus>("shortcut_status", { cycle: true }),
  saveCycle: (enabled: boolean, key: string) => invoke<ShortcutStatus>("save_shortcut", { cycle: true, enabled, key }),
  revision: () => invoke<number>("quick_entry_revision"),
  status: () => invoke<ShortcutStatus>("shortcut_status"),
  save: (enabled: boolean, key: string) => invoke<ShortcutStatus>("save_shortcut", { enabled, key }),
  show: () => invoke<void>("show_quick_entry"),
  listenLinks: (receive: (raw: unknown) => void) =>
    invoke<void>("quick_listen_links", { onLink: new Channel<string>(receive) }),
  showLink: (link: string) => invoke<void>("show_quick_entry", { link }),
  submit: (request: QuickEntryRequest) => invoke<void>("quick_entry_submit", { ...request }),
  search: (query: string) => invoke<Task[]>("quick_entry_search", { query }),
  edit: (request: QuickEditRequest) => invoke<"saved"|"conflict"|"invalidDate"|"invalidTime"|"invalidTitle">("quick_entry_edit", { ...request }),
  expand: (contentHeight: number | null) =>
    invoke<void>("quick_entry_expand", { expanded: contentHeight !== null, contentHeight }),
  hide: (pendingReceipt: boolean) => invoke<void>("hide_quick_entry",{pendingReceipt}),
  quickAutomation: (automationCommand: string) => invoke<void>("hide_quick_entry", { pendingReceipt: false, automationCommand }),
  configureYunxiao: () => invoke<void>("hide_quick_entry", { pendingReceipt: false, openConnections: true }),
};
