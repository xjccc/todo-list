import { invoke } from "@tauri-apps/api/core";
import type { AiConfig } from "./assistant";
import { defaultEffect, parseEffect, type ScreenEffect, type ReminderEffect } from "./reminderEffect";
import { operationId } from "./tasks";
import { scenePresets } from "./scenePresets";
import { readLibrary, validPrompt } from "./effectLibrary";

const promptKey = "todo-reminder-prompt-v1";
const legacyGenerationKey = "todo-reminder-generation-v1";
const generationsKey = "todo-reminder-generations-v2";

export interface GeneratedEffect { prompt: string; effect: ScreenEffect }

export function loadLastPrompt(): string {
  try {
    const prompt = localStorage.getItem(promptKey);
    return validPrompt(prompt) ? prompt : "";
  } catch { return ""; }
}

// Keep the last attempt separate so a failed generation can't replace a usable result.
export function rememberPrompt(prompt: string) {
  localStorage.setItem(promptKey, prompt);
}

function parseGeneration(value: unknown): GeneratedEffect {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || !("prompt" in value && "effect" in value) || !validPrompt(value.prompt)) {
    throw new Error("动效生成记录无效");
  }
  const effect = parseEffect(value.effect);
  if ("html" in effect) throw new Error("AI 动效不支持 HTML");
  return { prompt: value.prompt, effect };
}

export function readGenerations(): GeneratedEffect[] {
  const raw = localStorage.getItem(generationsKey);
  if (raw === null) {
    const legacy = localStorage.getItem(legacyGenerationKey);
    const previous = legacy === null ? [] : [parseGeneration(JSON.parse(legacy))];
    // The old active result could be older than the single last-generation slot.
    // Snapshot it before saving a new active choice can overwrite that slot.
    const { active } = readLibrary();
    if (!active.name && active.prompt && !("html" in active.effect) && !active.effect.tuning) {
      const spec = JSON.stringify(active.effect);
      const known = [...scenePresets, ...previous].some(item => item.prompt === active.prompt
        && JSON.stringify(item.effect) === spec);
      if (!known) previous.push({ prompt: active.prompt, effect: active.effect });
    }
    return previous;
  }
  const records: unknown = JSON.parse(raw);
  if (!Array.isArray(records)) throw new Error("动效生成历史格式无效");
  return records.map(parseGeneration);
}

export function migrateGenerations(records: GeneratedEffect[]) {
  if (records.length && localStorage.getItem(generationsKey) === null) writeGenerations(records);
}

function otherGenerations({ prompt, effect }: GeneratedEffect): GeneratedEffect[] {
  // parseEffect normalizes field order, including each scene layer.
  const spec = JSON.stringify(effect);
  return readGenerations().filter(item => item.prompt !== prompt || JSON.stringify(item.effect) !== spec);
}

function writeGenerations(records: GeneratedEffect[]): GeneratedEffect[] {
  // Persist even an empty list so the legacy record stays deleted.
  localStorage.setItem(generationsKey, JSON.stringify(records));
  return records;
}

export function rememberGeneration(item: GeneratedEffect): GeneratedEffect[] {
  const record = parseGeneration(item);
  return writeGenerations([record, ...otherGenerations(record)]);
}

export function removeGeneration(item: GeneratedEffect): GeneratedEffect[] {
  return writeGenerations(otherGenerations(parseGeneration(item)));
}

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
    return readLibrary().active.effect;
  } catch {
    // A corrupted local preference must not prevent a due task from appearing.
  }
  return defaultEffect;
}

export async function generateEffect(prompt: string, config: AiConfig, allowRepair: boolean): Promise<ScreenEffect> {
  const result = await invoke<unknown>("generate_reminder_effect", {
    requestId: operationId(), config, prompt, approved: true, allowRepair,
  });
  const effect = parseEffect(result);
  if ("html" in effect) throw new Error("AI 动效不支持 HTML");
  if (effect.tuning) throw new Error("AI 不能设置本地微调参数");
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

export function previewFullscreen(effect: ScreenEffect): Promise<void> {
  return invoke("preview_effect", { spec: JSON.stringify(effect) });
}

export function playDueEffect(effect: ScreenEffect, occurrence: string): Promise<void> {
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
