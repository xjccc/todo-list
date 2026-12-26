import { invoke } from "@tauri-apps/api/core";
import type { AiConfig } from "./assistant";
import { defaultEffect, parseEffect, type EffectSpec, type ReminderEffect } from "./reminderEffect";
import { operationId } from "./tasks";

const effectKey = "todo-reminder-effect-v1";

export function focusReminder(): Promise<boolean> {
  return invoke("focus_reminder");
}

export function readReminders(): Promise<boolean> {
  return invoke("read_reminders");
}

export function setReminders(enabled: boolean): Promise<void> {
  return invoke("set_reminders", { enabled });
}

export function loadEffect(): ReminderEffect {
  try {
    const value = localStorage.getItem(effectKey);
    if (value) return parseEffect(JSON.parse(value));
  } catch {
    // A corrupted local preference must not prevent a due task from appearing.
  }
  return defaultEffect;
}

export function saveEffect(effect: ReminderEffect) {
  localStorage.setItem(effectKey, JSON.stringify(parseEffect(effect)));
}

export async function generateEffect(prompt: string, config: AiConfig): Promise<EffectSpec> {
  const result = await invoke<unknown>("generate_reminder_effect", {
    requestId: operationId(), config, prompt, approved: true,
  });
  const effect = parseEffect(result);
  if ("html" in effect) throw new Error("AI 只能生成内置动效配置");
  return effect;
}

const muteKey = "todo-reminder-muted-v1";

export function soundEnabled() {
  try { return localStorage.getItem(muteKey) !== "yes"; }
  catch { return false; }
}

export function setSoundEnabled(enabled: boolean) {
  localStorage.setItem(muteKey, enabled ? "no" : "yes");
}

export function previewFullscreen(effect: EffectSpec): Promise<void> {
  return invoke("preview_effect", { spec: JSON.stringify(effect) });
}

export function playDueEffect(effect: EffectSpec, occurrence: string): Promise<void> {
  return invoke("play_due_effect", { spec: JSON.stringify(effect), occurrence });
}

export type ReminderAction = "dismiss" | "snooze" | "complete";

export interface ReminderEntry {
  task: import("./tasks").Task;
  token: string;
  occurrence: string;
  fireAt: string;
  followUp: boolean;
}

export interface QuietPeriod {
  enabled: boolean;
  start: string;
  end: string;
}

export interface QuietHours {
  lunch: QuietPeriod;
  night: QuietPeriod;
  passHigh: boolean;
  pauseUntil: string | null;
}

export interface CenterState {
  now: string;
  enabled: boolean;
  muted: boolean;
  hours: QuietHours;
  entries: ReminderEntry[];
}

export function readCenter(listing: boolean): Promise<CenterState> {
  return invoke("reminder_center", { listing });
}

export function saveQuietHours(hours: QuietHours, pauseMinutes?: number): Promise<void> {
  return invoke("save_quiet_hours", { hours, pauseMinutes });
}

export function answerCenter(token: string, action: ReminderAction): Promise<void> {
  return invoke("answer_center", { token, action });
}
