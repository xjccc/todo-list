import type { Task } from "../../src/tasks.ts";

export const today = "2026-12-28";
export const now = "09:00";

function task(id: string, title: string, createdOrder: number, options: Partial<Task> = {}): Task {
  return { id, title, createdOrder, priority: "normal", completed: false, dueDate: null, ...options };
}

// Fixed fictional task list. No IPC or persisted user data.
export const tasks: readonly Task[] = [
  task("minutes", "整理会议纪要", 1, {dueDate:"2026-12-29", schedule:{planDate:"2026-12-29"}}),
  task("expense", "核对报销资料", 2, {dueDate:"2026-12-31", schedule:{planDate:"2026-12-29"}}),
  task("summary", "提交季度总结", 3, {dueDate:"2027-01-02", schedule:{planDate:"2026-12-31"}}),
  task("reply", "回复合作方", 4, {dueDate:"2026-12-31", schedule:{waitingUntil:"2026-12-31 09:00"}}),
  task("check", "周例行检查", 5, {dueDate:"2027-01-02", schedule:{planDate:"2027-01-02", repeat:{kind:"weekly",weekdays:[6]}}}),
  task("ideas", "收集灵感", 6),
  task("archive", "已归档资料", 7, {dueDate:"2026-12-31", completed:true}),
  task("old", "旧报销单", 8, {dueDate:"2026-12-27"}),
];
