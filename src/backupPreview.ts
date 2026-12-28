import type { Task } from "./tasks";

// Native task and backup IPC serialize the same task schema. Compare values,
// not object key order; normalize old optional fields to their storage defaults.
function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).filter(key => record[key] !== undefined).sort()
      .map(key => JSON.stringify(key) + ":" + stable(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function taskValue(task: Task) {
  return stable({ ...task, dueTime: task.dueTime ?? null, priority: task.priority ?? "normal", schedule: task.schedule ?? {} });
}

export function compareRestoreTasks(current: readonly Task[], backup: readonly Task[]) {
  const currentById = new Map(current.map(task => [task.id, task]));
  const backupById = new Map(backup.map(task => [task.id, task]));
  const removed = current.filter(task => !backupById.has(task.id));
  const added = backup.filter(task => !currentById.has(task.id));
  const changed = backup.filter(task => {
    const previous = currentById.get(task.id);
    return previous !== undefined && taskValue(previous) !== taskValue(task);
  });
  return {removed, added, changed,
    currentUnfinished:current.filter(task => !task.completed).length,
    backupUnfinished:backup.filter(task => !task.completed).length};
}

export function sameRestoreSnapshot(previous: readonly Task[], latest: readonly Task[]): boolean {
  if (previous.length !== latest.length) return false;
  const byId = new Map(previous.map(task => [task.id, taskValue(task)]));
  return byId.size === previous.length && new Set(latest.map(task => task.id)).size === latest.length &&
    latest.every(task => byId.get(task.id) === taskValue(task));
}
