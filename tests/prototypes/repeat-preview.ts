import { validCalendarDate } from "../../src/tasks.ts";
import type { Repeat } from "../../src/tasks.ts";

type Preview = { state: "invalid"; message: string } | { state: "none" } | { state: "ready"; dates: string[] };
const dayMs = 86_400_000;
const lastDay = Date.parse("9999-12-31T00:00:00Z") / dayMs;
const kinds: Repeat["kind"][] = ["daily", "workdays", "weekly", "monthly", "monthEnd", "interval", "afterCompletion"];

function dayNumber(value: string): number {
  return Date.parse(value + "T00:00:00Z") / dayMs;
}

function dateFromDay(day: number): Date {
  return new Date(day * dayMs);
}

function isoDay(day: number): string {
  return dateFromDay(day).toISOString().slice(0, 10);
}

function monthStart(year: number, month: number): number {
  // Month is zero-based. setUTCFullYear also handles years 1–99 without 1900 offset.
  const date = new Date(0);
  date.setUTCFullYear(year, month, 1);
  return date.getTime() / dayMs;
}

function within(value: number | undefined, max: number): boolean {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= max;
}

function validRule(rule: Repeat, due: string): boolean {
  if (!kinds.includes(rule.kind) || (rule.until !== undefined &&
      (!validCalendarDate(rule.until) || rule.until < due))) return false;
  if ((rule.kind === "weekly") !== (rule.weekdays !== undefined) ||
      (rule.kind === "monthly") !== (rule.day !== undefined) ||
      (["interval", "afterCompletion"].includes(rule.kind)) !== (rule.every !== undefined)) return false;
  if (rule.weekdays && (!rule.weekdays.length || new Set(rule.weekdays).size !== rule.weekdays.length ||
      !rule.weekdays.every(day => within(day, 7)))) return false;
  if (rule.day !== undefined && !within(rule.day, 31)) return false;
  return rule.every === undefined || within(rule.every, 365);
}

/** Prototype translation of Repeat::next_date for completing, never skipping. UTC days are civil-date labels only. */
function nextDate(rule: Repeat, due: number, completed: number): number {
  const first = Math.max(due + 1, completed);
  switch (rule.kind) {
    case "daily": return first;
    case "workdays":
    case "weekly": {
      const weekdays = rule.weekdays ?? [1, 2, 3, 4, 5];
      let candidate = first;
      while (!weekdays.includes(dateFromDay(candidate).getUTCDay() || 7)) candidate++;
      return candidate;
    }
    case "monthly":
    case "monthEnd": {
      const date = dateFromDay(first);
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth();
      const requestedDay = rule.day ?? 31;
      const candidateForMonth = (m: number) => Math.min(
        monthStart(year, m) + requestedDay - 1, monthStart(year, m + 1) - 1);
      const candidate = candidateForMonth(month);
      return candidate >= first ? candidate : candidateForMonth(month + 1);
    }
    case "interval": {
      const period = rule.every!;
      const offset = (first - due) % period;
      return first + (offset === 0 ? 0 : period - offset);
    }
    case "afterCompletion": return completed + rule.every!;
  }
}

export function repeatPreview(due: string, completed: string, rule?: Repeat): Preview {
  if (!validCalendarDate(due) || !validCalendarDate(completed)) {
    return { state: "invalid", message: "请输入有效的公历日期（0001–9999 年，YYYY-MM-DD）。" };
  }
  if (!rule) return { state: "none" };
  if (!validRule(rule, due)) {
    return { state: "invalid", message: "请核对重复参数和结束日期（不得早于本次截止日）。" };
  }

  const dates: string[] = [];
  const end = rule.until === undefined ? lastDay : dayNumber(rule.until);
  let origin = dayNumber(due);
  let today = dayNumber(completed);
  for (let i = 0; i < 3; i++) {
    const next = nextDate(rule, origin, today);
    if (next > end) break;
    dates.push(isoDay(next));
    // All subsequent occurrences assume completion on their own due date.
    origin = today = next;
  }
  return { state: "ready", dates };
}
