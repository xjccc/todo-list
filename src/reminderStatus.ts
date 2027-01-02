import { validDeadline, type Task } from "./tasks";

/** A deadline with a time participates in the native reminder schedule. */
export function hasTimedDeadline(task: Pick<Task, "dueDate" | "dueTime">): boolean {
  return !!task.dueDate && !!task.dueTime && validDeadline(task.dueDate, task.dueTime);
}

export function hasReminderTime(task: Task): boolean {
  return !task.completed && (hasTimedDeadline(task) || !!task.schedule?.remindBefore || !!task.schedule?.waitingUntil);
}
