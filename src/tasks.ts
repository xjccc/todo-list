export type Priority = "low" | "normal" | "high";
export const priorityLabels: Record<Priority,string> = { low:"低", normal:"普通", high:"高" };

export interface Deadline {
  dueDate: string | null;
  dueTime: string | null;
}

export type Repeat = {
  kind: "daily" | "workdays" | "weekly" | "monthly" | "monthEnd" | "interval" | "afterCompletion";
  weekdays?: number[];
  day?: number;
  every?: number;
  until?: string;
};

export function repeatLabel(rule: Repeat): string {
  switch (rule.kind) {
    case "daily": return "每天";
    case "workdays": return "周一至周五";
    case "weekly": return "每周" + rule.weekdays?.map(n => " 一二三四五六日"[n]).join("、");
    case "monthly": return "每月 " + rule.day + " 日";
    case "monthEnd": return "每月最后一天";
    case "interval": return "每 " + rule.every + " 天";
    case "afterCompletion": return "完成 " + rule.every + " 天后";
  }
}

export interface ChecklistItem {
  text: string;
  done: boolean;
}

export interface Schedule {
  icon?: string;
  hint?: string;
  checklist?: ChecklistItem[];
  repeat?: Repeat;
  planDate?: string;
  focusDate?: string;
  waitingUntil?: string;
  remindBefore?: number;
}

export interface NewTask extends Deadline {
  id: string;
  title: string;
  schedule?: Schedule;
}

export interface Task {
  id: string;
  title: string;
  dueDate: string | null;
  dueTime?: string | null;
  completed: boolean;
  createdOrder: number;
  priority: Priority;
  schedule?: Schedule;
}

export interface Backup {
  version: 1 | 2 | 3 | 4 | 5;
  tasks: Task[];
}

export interface Snapshot {
  id: number;
  day: string;
  kind: "daily" | "beforeRestore";
}

import type { AiAction } from "./assistant";
import type { DisplayPreferences } from "./preferences";

export type Mutation =
  | { type: "skipOccurrence"; expected: Task }
  | { type: "schedule"; expected: Task; schedule: Schedule }
  | { type: "createBatch"; items: NewTask[] }
  | { type: "mergeDraft"; expected: Task; item: NewTask }
  | { type: "setPriority"; id: string; priority: Priority }
  | { type: "applyAi"; expected: Task[]; operations: AiAction[] }
  | ({ type: "create"; id: string; title: string } & Deadline)
  | { type: "rename"; id: string; expected: Task; title: string }
  | ({ type: "reschedule"; id: string; expected: Deadline; remindBefore?: number } & Deadline)
  | { type: "complete"; id: string; expected: Task; completed: boolean }
  | { type: "delete"; id: string; expected: Task }
  | { type: "undoDelete"; task: Task }
  | { type: "clearCompleted"; expected: Task[] }
  | { type: "undoClearCompleted"; clearId: string; tasks: Task[] }
  | { type: "restore"; backup: Backup };

// Mirrors the native merge guard. A plain search match can be too broad for a write.
export function mergeableTitle(a: string, b: string): boolean {
  const normalize = (text: string) =>
    Array.from(text.replace(/\p{White_Space}/gu, ""), c => c.toLowerCase()).join("");
  const left = normalize(a), right = normalize(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const x = Array.from(left), y = Array.from(right);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2 || 2 * short.length < long.length) return false;
  let i = 0;
  for (const c of long) {
    if (short[i] === c) i++;
    if (i === short.length) return true;
  }
  return false;
}

export function localDay(date = new Date()): string {
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function localTime(date = new Date()): string {
  return [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
}

export function validClockTime(value: string): boolean {
  return value.length === 5 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function validDeadline(date: string | null, time?: string | null): boolean {
  return date === null ? time == null : validCalendarDate(date) && (time == null || validClockTime(time));
}

/** Match the native SQLite date contract (Gregorian years 0001–9999). */
export function validCalendarDate(value: string): boolean {
  if (value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function utcCalendarDay(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, date);
  return value.getTime();
}

export function nextDay(day: string): string {
  const value = new Date(utcCalendarDay(day) + 86_400_000);
  return value.toISOString().slice(0, 10);
}

export function isOverdue(day: string | null, today: string, time?: string | null, now = localTime()): boolean {
  return day !== null && (day < today || (day === today && time != null && time < now));
}

function dayLabel(day: string | null, today: string, completed: boolean, short: boolean): string {
  if (!day) return "无日期";
  if (day === today) return "今天";
  if (day === nextDay(today)) return "明天";
  if (day < today && !completed) {
    return `逾期 ${Math.round((utcCalendarDay(today) - utcCalendarDay(day)) / 86_400_000)} 天`;
  }
  if (short && day.slice(0, 4) === today.slice(0, 4)) {
    return `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`;
  }
  return day;
}

export function dateLabel(day: string | null, today: string, completed = false, time?: string | null, now = localTime(), short = false): string {
  const label = dayLabel(day, today, completed, short);
  if (!day || !time) return label;
  if (!completed && day === today && time < now) return `逾期 ${time}`;
  return `${label} ${time}`;
}

export function shortDateLabel(day: string | null, today: string, completed = false, time?: string | null, now = localTime()): string {
  return dateLabel(day, today, completed, time, now, true);
}

export type ListView = "all" | "today" | "waiting";

export function waiting(task: Task, today: string, now: string) {
  return !!task.schedule?.waitingUntil && task.schedule.waitingUntil > today + " " + now;
}

export function forToday(task: Task, today: string, now: string) {
  if (task.completed || waiting(task, today, now)) return false;
  const schedule = task.schedule;
  return !!schedule?.waitingUntil || schedule?.focusDate === today ||
    (!!schedule?.planDate && schedule.planDate <= today) || (!!task.dueDate && task.dueDate <= today);
}

export function unfinished(tasks: readonly Task[], today: string, view: ListView, now = localTime()): Task[] {
  if (view === "waiting") {
    return tasks.filter(task => !task.completed && task.schedule?.waitingUntil)
      .sort((a, b) => (a.schedule?.waitingUntil ?? "").localeCompare(b.schedule?.waitingUntil ?? ""));
  }
  return tasks.filter(task => !task.completed && (view === "all" || forToday(task, today, now)))
    .sort((a, b) => {
      if (a.dueDate === b.dueDate) {
        // A date without a time stays current through the whole day.
        const left = a.dueTime ?? "24:00", right = b.dueTime ?? "24:00";
        return left === right ? a.createdOrder - b.createdOrder : left < right ? -1 : 1;
      }
      if (a.dueDate === null) return 1;
      if (b.dueDate === null) return -1;
      return a.dueDate < b.dueDate ? -1 : 1;
    });
}

export function operationId(): string {
  // WebView custom protocols do not universally expose crypto.randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isCompositionKey(event: KeyboardEvent, composing: boolean): boolean {
  return composing || event.isComposing || event.keyCode === 229;
}

// SQLite records local wall minutes. Use a calendar axis for the same rollover
// rules on both systems, including a reminder on the previous calendar day.
export function wallMinutes(day: string, time: string) {
  return utcCalendarDay(day) / 60_000 + Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function advanceTime(day: string, time: string, minutes: number) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080 ||
      !validCalendarDate(day) || !validClockTime(time)) return "";
  const value = new Date((wallMinutes(day, time) - minutes) * 60_000);
  if (value.getUTCFullYear() < 1) return "";
  return value.toISOString().slice(0, 16).replace("T", " ");
}

export function countdown(task: Task, today: string, now: string) {
  if (!task.dueDate || !task.dueTime) return "";
  const minutes = wallMinutes(task.dueDate, task.dueTime) - wallMinutes(today, now);
  if (minutes < 0 || minutes > 1440) return "";
  if (!minutes) return "现在到期";
  if (minutes < 60) return minutes + " 分钟后";
  const rest = minutes % 60;
  return Math.floor(minutes / 60) + " 小时" + (rest ? rest + " 分" : "") + "后";
}

export function backlog(task: Task, today: string, now: string) {
  return !task.completed && !task.schedule?.waitingUntil &&
    isOverdue(task.dueDate, today, task.dueTime, now);
}

function upcomingRank(task: Task, today: string, now: string) {
  if (task.dueDate && task.dueTime && !isOverdue(task.dueDate, today, task.dueTime, now) &&
      wallMinutes(task.dueDate, task.dueTime) - wallMinutes(today, now) <= 60) return 0;
  if (task.schedule?.waitingUntil) return 1;
  if (task.schedule?.focusDate === today) return 2;
  if (forToday(task, today, now)) return 3;
  return 4;
}

export function focusedTasks(tasks: readonly Task[], today: string, display: DisplayPreferences, now = localTime()): Task[] {
  const result = unfinished(tasks, today, display.focus === "today" ? "today" : "all", now)
    .filter(task => !waiting(task, today, now));
  if (display.focus === "highlights") return result.filter(task => task.schedule?.focusDate === today).slice(0, display.count);
  if (display.focus === "upcoming") {
    return result.filter(task => !backlog(task, today, now))
      .sort((a, b) => upcomingRank(a, today, now) - upcomingRank(b, today, now))
      .slice(0, display.count);
  }
  if (display.focus === "deadline") return result.filter(task => task.dueDate !== null).slice(0, display.count);
  if (display.focus === "priority") {
    const rank = { high: 2, normal: 1, low: 0 };
    result.sort((a, b) => rank[b.priority ?? "normal"] - rank[a.priority ?? "normal"]);
  }
  return result.slice(0, display.count);
}
