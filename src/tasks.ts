export type Priority = "low" | "normal" | "high";
export const priorityLabels: Record<Priority,string> = { low:"低", normal:"普通", high:"高" };

export interface Task {
  id: string;
  title: string;
  dueDate: string | null;
  completed: boolean;
  createdOrder: number;
  priority: Priority;
}

export interface Backup {
  version: 1 | 2;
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
  | { type: "setPriority"; id: string; priority: Priority }
  | { type: "applyAi"; expected: Task[]; operations: AiAction[] }
  | { type: "create"; id: string; title: string; dueDate: string | null }
  | { type: "rename"; id: string; title: string }
  | { type: "reschedule"; id: string; dueDate: string | null }
  | { type: "complete"; id: string; completed: boolean }
  | { type: "delete"; id: string }
  | { type: "undoDelete"; task: Task }
  | { type: "restore"; backup: Backup };

export function localDay(date = new Date()): string {
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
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

export function dateLabel(day: string | null, today: string, completed = false): string {
  if (!day) return "无日期";
  if (day === today) return "今天";
  if (day === nextDay(today)) return "明天";
  if (day < today && !completed) {
    return `逾期 ${Math.round((utcCalendarDay(today) - utcCalendarDay(day)) / 86_400_000)} 天`;
  }
  return day;
}

export function shortDateLabel(day: string | null, today: string, completed = false): string {
  const label = dateLabel(day, today, completed);
  if (!day || label !== day || day.slice(0, 4) !== today.slice(0, 4)) return label;
  return `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`;
}

export function unfinished(tasks: readonly Task[], today: string, view: "all" | "today"): Task[] {
  return tasks.filter((task) => !task.completed && (view === "all" || (task.dueDate !== null && task.dueDate <= today)))
    .sort((a, b) => {
      if (a.dueDate === b.dueDate) return a.createdOrder - b.createdOrder;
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

export function focusedTasks(tasks: readonly Task[], today: string, display: DisplayPreferences): Task[] {
  const result = unfinished(tasks, today, display.focus === "today" ? "today" : "all");
  if (display.focus === "deadline") return result.filter(task => task.dueDate !== null).slice(0, display.count);
  if (display.focus === "priority") {
    const rank = { high: 2, normal: 1, low: 0 };
    result.sort((a, b) => rank[b.priority ?? "normal"] - rank[a.priority ?? "normal"]);
  }
  return result.slice(0, display.count);
}
