import { invoke } from "@tauri-apps/api/core";
import { computed, shallowRef } from "vue";

const labels = {
  succeeded: "执行成功",
  failed: "执行失败",
  unknown: "结果待核对",
  cancelled: "已停止",
  skipped: "已跳过",
} as const;

interface ResultSummary {
  seq: number;
  name: string;
  stepIndex: number;
  status: keyof typeof labels;
  loginRequired?: boolean;
  runId?: number;
}

export interface LoginResult extends ResultSummary {
  status: "failed";
  loginRequired: true;
  runId: number;
}

function valid(value: unknown): value is ResultSummary {
  return !!value && typeof value === "object"
    && "seq" in value && typeof value.seq === "number" && Number.isSafeInteger(value.seq) && value.seq > 0
    && "name" in value && typeof value.name === "string" && !!value.name.trim()
    && "stepIndex" in value && typeof value.stepIndex === "number" && Number.isInteger(value.stepIndex)
    && value.stepIndex >= 0 && value.stepIndex < 8
    && "status" in value && typeof value.status === "string" && Object.hasOwn(labels, value.status);
}

// Only the sequence is saved. Details and captured text stay in the execution center.
const key = "todo.automation.seenResult";
function lastSeen() {
  try {
    const seq = Number(localStorage.getItem(key));
    if (Number.isSafeInteger(seq) && seq > 0) return seq;
  } catch { /* A session-only dismissal is sufficient when storage is unavailable. */ }
  return 0;
}

export function useActionResults() {
  let after = lastSeen();
  let generation = 0;
  const results = shallowRef<ResultSummary[]>([]);
  const resumedSequences = new Set<number>();
  const loginSignals = computed(() => results.value.filter((row): row is LoginResult =>
    row.status === "failed" && row.loginRequired === true && typeof row.runId === "number"
    && Number.isSafeInteger(row.runId) && row.runId > 0));
  function markResumed(id: number) {
    const signal = loginSignals.value.find(row => row.runId === id);
    if (!signal) return;
    // A consumed checkpoint may lose its login metadata on the next read.
    // Suppress only this sequence, preserving other unread failures.
    resumedSequences.add(signal.seq);
    results.value = results.value.filter(row => row.seq !== signal.seq);
  }
  const summary = computed(() => {
    const [one] = results.value;
    if (!one) return;
    const failed = results.value.filter(item => item.status === "failed").length;
    const unknown = results.value.filter(item => item.status === "unknown").length;
    const warning = !!(failed || unknown);
    if (results.value.length === 1) {
      const step = warning ? " · 第 " + (one.stepIndex + 1) + " 步" : "";
      return { warning, text: one.name + step + " · " + labels[one.status] };
    }
    const success = results.value.filter(item => item.status === "succeeded").length;
    const stopped = results.value.length - success - failed - unknown;
    const text = [
      failed && failed + " 项失败", unknown && unknown + " 项待核对",
      success && success + " 项成功", stopped && stopped + " 项未完成",
    ].filter(Boolean).join(" · ");
    return { warning, text };
  });

  async function refresh() {
    const ticket = ++generation;
    try {
      const rows: unknown = await invoke("automation_results", { after });
      if (ticket !== generation || !Array.isArray(rows) || rows.length > 100 || !rows.every(valid)) return;
      if (rows.some((row, i) => row.seq <= after || (i > 0 && row.seq >= rows[i - 1].seq))) return;
      results.value = rows.filter(row => !resumedSequences.has(row.seq));
    } catch { /* Keep the last verified result; the center reports read failures. */ }
  }

  function invalidate() {
    generation++;
    results.value = [];
  }

  function dismiss() {
    if (!results.value.length) return;
    generation++;
    after = results.value[0].seq;
    for (const seq of resumedSequences) if (seq <= after) resumedSequences.delete(seq);
    results.value = [];
    try { localStorage.setItem(key, String(after)); } catch { /* Keep the local cursor. */ }
  }

  return { summary, refresh, invalidate, dismiss, loginSignals, markResumed };
}
