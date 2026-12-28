// Date-only task projection. It does not infer new recurrence instances or change tasks.
import { nextDay, validCalendarDate, waiting } from "../../src/tasks.ts";
import type { Task } from "../../src/tasks.ts";

export interface DayEntry {
  task: Task;
  planned: boolean;
  due: boolean;
  waiting: boolean;
}

export interface AgendaDay {
  date: string;
  entries: DayEntry[];
  plannedCount: number;
  dueCount: number;
}

// Reuse the application's date-only calendar axis, independent of time-zone offsets.
export function weekAgenda(tasks: readonly Task[], today: string, now: string): AgendaDay[] {
  if (!validCalendarDate(today)) return [];
  const days: AgendaDay[] = [];
  let date = today;
  for (let i = 0; i < 7; i++) {
    date = nextDay(date);
    if (!validCalendarDate(date)) break;
    const entries: DayEntry[] = [];
    for (const task of tasks) {
      if (task.completed) continue;
      const planned = task.schedule?.planDate === date;
      const due = task.dueDate === date;
      if (planned || due) entries.push({task, planned, due, waiting: waiting(task, today, now)});
    }
    days.push({
      date, entries,
      plannedCount: entries.filter(entry => entry.planned).length,
      dueCount: entries.filter(entry => entry.due).length,
    });
  }
  return days;
}
