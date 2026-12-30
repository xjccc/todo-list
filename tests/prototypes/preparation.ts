import { unfinished, validCalendarDate, validClockTime } from "../../src/tasks.ts";
import type { Task, ChecklistItem } from "../../src/tasks.ts";

export interface PreparationRow {
  id: string;
  title: string;
  planDate?: string;
  dueDate: string | null;
  dueTime?: string | null;
  waitingUntil?: string;
  focusDate?: string;
  items: readonly ChecklistItem[];
}

// Same eligibility and ordering as the actual Today view; no recurrence expansion.
export function todayPreparation(tasks: readonly Task[], today: string, now: string): PreparationRow[] {
  if (!validCalendarDate(today) || !validClockTime(now)) return [];
  return unfinished(tasks, today, "today", now).map(task => ({
    id: task.id, title: task.title, planDate: task.schedule?.planDate,
    dueDate: task.dueDate, dueTime: task.dueTime, waitingUntil: task.schedule?.waitingUntil,
    focusDate: task.schedule?.focusDate,
    items: (task.schedule?.checklist ?? []).map(item => ({text:item.text, done:item.done})),
  }));
}

export function remainingPreparation(rows: readonly PreparationRow[]) {
  return rows.map(row => ({...row, items:row.items.filter(item => !item.done)}))
    .filter(row => row.items.length > 0);
}
