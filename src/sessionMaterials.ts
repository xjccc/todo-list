import { invoke } from "@tauri-apps/api/core";
import { validCalendarDate } from "./tasks";

type Candidate = { id: string; title: string };
export interface Materials {
  start: string;
  end: string;
  next: string;
  inRange: number;
  matched: number;
  excluded: number;
  eligible: Candidate[];
}

function isDay(value: unknown): value is string {
  return typeof value === "string" && validCalendarDate(value);
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isCandidate(value: unknown): value is Candidate {
  return !!value && typeof value === "object"
    && "id" in value && typeof value.id === "string" && !!value.id.trim()
    && "title" in value && typeof value.title === "string" && !!value.title.trim();
}

function valid(result: unknown, taskId: string): result is Materials {
  if (!result || typeof result !== "object"
    || !("start" in result && isDay(result.start) && "end" in result && isDay(result.end)
      && "next" in result && isDay(result.next) && result.start <= result.end && result.end < result.next)
    || !("inRange" in result && isCount(result.inRange) && "matched" in result && isCount(result.matched)
      && result.inRange >= result.matched && "excluded" in result && isCount(result.excluded))
    || !("eligible" in result && Array.isArray(result.eligible)
      && result.eligible.length + result.excluded === result.matched)) return false;
  const rows: unknown[] = Array.from(result.eligible);
  if (!rows.every(isCandidate)) return false;
  const ids = new Set(rows.map(row => row.id));
  return ids.size === rows.length && !ids.has(taskId);
}

// The local preview needs the filters only. The instruction and the manually
// added text are never sent as part of a lookup.
export async function sessionCandidates(taskId: string, date: string, keyword: string): Promise<Materials> {
  const result = await invoke<unknown>("session_candidates", { taskId, date, keyword });
  if (!valid(result, taskId)) throw "待办预览不完整，请重新核对";
  return result;
}
