export interface Task {
  id: string;
  title: string;
  dueDate: string | null;
  completed: boolean;
  createdOrder: number;
}

export interface Backup {
  version: 1;
  tasks: Task[];
}

export interface Snapshot {
  id: number;
  day: string;
  kind: "daily" | "beforeRestore";
}

export type Mutation =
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
