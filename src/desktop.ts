import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Backup, Mutation, Snapshot, Task } from "./tasks";

import type { PreferencesState, DisplayPreferences, ViewMode } from "./preferences";
import type { AiSettings, AiConfig, AiRequest, AiProposal } from "./assistant";

import type { UpdateStatus } from "./update";

export type WindowMaterial = "opaque" | "liquidGlass" | "vibrancy" | "mica";

type TrayAction = { type: "show" | "settings" | "connections" } | { type: "mode"; mode: ViewMode }
  | { type: "automation"; command: string };

export const desktop = {
  available: isTauri,
  updateStatus:()=>invoke<UpdateStatus>("update_status"),
  setAutoCheck:(enabled:boolean)=>invoke<UpdateStatus>("set_auto_check",{enabled}),
  checkUpdate:()=>invoke<UpdateStatus>("check_update"),
  downloadUpdate:(version:string)=>invoke<UpdateStatus>("download_update",{version,confirmed:true}),
  cancelUpdate:()=>invoke<UpdateStatus>("cancel_update"),
  installUpdate:(version:string)=>invoke<UpdateStatus>("install_update",{version,confirmed:true}),
  preferences: () => invoke<PreferencesState>("read_preferences"),
  switchDisplay:(display:DisplayPreferences)=>invoke<PreferencesState>("switch_display",{display}),
  savePreferences: (display: DisplayPreferences, launchAtLogin: boolean | null) => invoke<PreferencesState>("save_preferences", { display, launchAtLogin }),
  settingsWindow: (expanded: boolean) => invoke<void>("settings_window", { expanded }),
  snapWindow:()=>invoke<void>("snap_window"),
  collapseWindow:(collapsed:boolean)=>invoke<boolean>("set_window_collapsed",{collapsed}),
  dragWindow:()=>invoke<void>("drag_window"),
  menuIntent: (connectionsOnly: boolean) => invoke<TrayAction | null>("menu_intent", { connectionsOnly }),
  aiSettings: () => invoke<AiSettings>("read_ai_settings"),
  saveAiSettings: (config: AiConfig) => invoke<AiSettings>("save_ai_settings", { config }),
  addAiProfile: (config:AiConfig, revision:number) => invoke<AiSettings>("add_ai_profile",{config,revision}),
  switchAiProfile: (profileId:string, revision:number) => invoke<AiSettings>("switch_ai_profile",{profileId,revision}),
  deleteAiProfile: (revision:number) => invoke<AiSettings>("delete_ai_profile",{revision}),
  saveAiKey: (key: string, revision:number) => invoke<AiSettings>("save_ai_key", { key,revision }),
  clearAiKey: (revision:number) => invoke<AiSettings>("clear_ai_key",{revision}),
  generateAi: (requestId: string, request: AiRequest) => invoke<AiProposal>("generate_ai", { requestId, request, approved: true }),
  material: () => invoke<WindowMaterial>("window_material"),
  tasks: () => invoke<Task[]>("list_tasks"),
  snoozes: () => invoke<Record<string, string>>("read_snoozes"),
  mutate: (operationId: string, day: string, operation: Mutation) =>
    invoke<Task[]>("mutate_tasks", { operationId, day, operation }),
  pin: () => invoke<boolean>("read_pin"),
  setPin: (pinned: boolean) => invoke<boolean>("set_pin", { pinned }),
  exportBackup: () => invoke<boolean>("export_backup"),
  pickBackup: () => invoke<Backup | null>("pick_backup"),
  snapshots: () => invoke<Snapshot[]>("list_snapshots"),
  snapshot: (id: number) => invoke<Backup>("read_snapshot", { id }),
};
