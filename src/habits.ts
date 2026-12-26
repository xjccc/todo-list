// Keep only a bounded scene counter, never the task title, text or time of day.
const prefix = "todo:lead:v1:";
const event = "todo-habits-changed";
function last(scene: string) {
  try {
    const match = /^(\d{1,5}):([12])$/.exec(localStorage.getItem(prefix + scene) ?? "");
    if (match && Number(match[1]) <= 10080) return { minutes: Number(match[1]), count: Number(match[2]) };
  } catch { /* Storage may be unavailable in a restricted webview. */ }
}

export function preferredLead(scene: string) {
  const value = last(scene);
  return value?.count === 2 ? value.minutes : undefined;
}

export function recordLead(scene: string | undefined, minutes: number) {
  if (!scene || !Number.isInteger(minutes) || minutes < 0 || minutes > 10080) return;
  const count = last(scene)?.minutes === minutes ? 2 : 1;
  try {
    localStorage.setItem(prefix + scene, minutes + ":" + count);
    window.dispatchEvent(new Event(event));
  } catch { /* A preference must never affect a task write. */ }
}

export function clearHabits() {
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
  window.dispatchEvent(new Event(event));
}
