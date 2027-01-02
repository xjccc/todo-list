import type { Task } from "./tasks";

// The row owns its draft until the main window starts the write.
export interface TitleEdit {
  expected: Task;
  title: string;
  finish(): void;
}
export type PrepareTitleEdit = () => TitleEdit | null;

export interface EditCheckboxActivation {
  checkbox: HTMLInputElement;
  bounds: DOMRectReadOnly;
  at: number;
}

// Match the native Rename mutation: a new title clears only its AI icon and hint.
export function taskAfterRename(task: Task, title: string): Task {
  const renamed = { ...task, title };
  if (task.schedule) {
    const schedule = { ...task.schedule };
    delete schedule.icon;
    delete schedule.hint;
    if (Object.keys(schedule).length) renamed.schedule = schedule;
    else delete renamed.schedule;
  }
  return renamed;
}
