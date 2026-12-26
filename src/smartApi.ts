import { invoke } from "@tauri-apps/api/core";
import { operationId, type Schedule } from "./tasks";

export type SmartMode = "local" | "hybrid" | "ai";
export interface SmartFeatures {
  title: boolean;
  lead: boolean;
  schedule: boolean;
  icon: boolean;
  hint: boolean;
  checklist: boolean;
}
interface Selection {
  mode: SmartMode;
  autoSend: boolean;
  learn: boolean;
  dailyPlan: boolean;
  features: SmartFeatures;
  revision: number;
  profileRevision: number;
}

export interface SmartPrefs extends Selection {
  providerLabel: string;
  ready: boolean;
}
export interface SmartResult {
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  schedule?: Schedule;
  note?: string;
}
export interface SmartPolicy extends Selection {
  prompt: string;
  limits: { maxCalls: number; rateMilli: number; budgetFen: number };
}
export interface SmartSettings {
  policy: SmartPolicy;
  providerLabel: string;
  ready: boolean;
  day: string;
  usage: { calls: number; tokens: number; estimatedCalls: number; costMicro: number; unpricedCalls: number };
}

// The native layer authorizes the provider revision and validates any model response.
// Neither settings with custom instructions nor usage metrics reach the shortcut window.
export async function readSmartPrefs(): Promise<SmartPrefs> {
  return invoke<SmartPrefs>("read_smart_prefs");
}

export async function recognizeEntry(text: string, approved: boolean, prefs?: SmartPrefs): Promise<SmartResult> {
  const { revision, profileRevision } = prefs ?? await readSmartPrefs();
  return invoke<SmartResult>("recognize_entry", {
    requestId: operationId(), text, approved, revision, profileRevision,
  });
}

export function readSmartSettings(): Promise<SmartSettings> {
  return invoke<SmartSettings>("read_smart_settings");
}

export function saveSmartSettings(policy: SmartPolicy): Promise<SmartSettings> {
  return invoke<SmartSettings>("save_smart_settings", {
    policy: { ...policy, features: { ...policy.features }, limits: { ...policy.limits } },
  });
}
