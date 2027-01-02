import { invoke } from "@tauri-apps/api/core";
import type { Run } from "./automation";

export type HistoryScope = { kind: "selected"; ids: number[] } | { kind: "all" } | { kind: "older"; days: 7 | 30 };
export interface HistoryPreview {
  count: number;
  resumable: number;
  unknown: number;
  token: string;
}

const finalStates = new Set<Run["status"]>(["succeeded", "failed", "cancelled", "skipped", "unknown"]);
function positiveId(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

// Keep the native order of groups (pending first), then order attempts within
// each group by issuance. A retry may reuse a step index, never the run ID.
export function groupRuns(runs: Run[]) {
  const grouped = new Map<string, Run[]>();
  for (const run of runs) {
    const key = positiveId(run.groupId) ? "group-" + run.groupId : "run-" + run.id;
    const steps = grouped.get(key);
    if (steps) steps.push(run);
    else grouped.set(key, [run]);
  }
  return Array.from(grouped, ([key, steps]) => {
    steps.sort((a, b) => a.id - b.id);
    const latest = steps[steps.length - 1];
    const id = positiveId(latest.groupId) ? latest.groupId : undefined;
    const removable = !!id && steps.every(run => finalStates.has(run.status));
    // An issued step can still succeed after a stop. The group did not finish.
    const status = latest.stopped && latest.status === "succeeded" ? "cancelled" : latest.status;
    return { key, id, steps, latest, removable, status };
  });
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export async function previewHistory(scope: HistoryScope): Promise<HistoryPreview> {
  const raw = await invoke<unknown>("automation_history_preview", { scope });
  if (raw && typeof raw === "object" && "count" in raw && count(raw.count)
    && "resumable" in raw && count(raw.resumable) && raw.resumable <= raw.count
    && "unknown" in raw && count(raw.unknown) && raw.unknown <= raw.count
    && "token" in raw && typeof raw.token === "string" && /^[a-f0-9]{64}$/.test(raw.token)
    && (scope.kind !== "selected" || raw.count === scope.ids.length)) {
    return { count: raw.count, resumable: raw.resumable, unknown: raw.unknown, token: raw.token };
  }
  throw "无法核对要删除的记录，请刷新后重试。";
}

export async function deleteHistory(scope: HistoryScope, preview: HistoryPreview) {
  const result = await invoke<unknown>("automation_history_delete", { scope, token: preview.token });
  if (result !== preview.count) throw "未能确认删除结果，请核对刷新后的执行记录。";
}
