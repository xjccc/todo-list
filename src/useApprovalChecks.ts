import { computed, onBeforeUnmount, shallowReactive, type Ref } from "vue";
import { automation, isDesktop, needsConnection, type AutomationState, type Run } from "./automation";

interface Check {
  detail: string;
  pending: boolean;
  foreground: boolean;
  error?: string;
}

// A close and immediate reopen can leave the old native read in flight.
// Serialize these read-only checks even across dialog instances.
let reads = Promise.resolve();

const stamp = /^窗口与控件校验码 [a-f0-9]{24} [a-f0-9]{24}(?: -|(?:\.v2(?:\.[a-f0-9]{6}){5})? [a-f0-9]{24})\n/;

export function useApprovalChecks(
  state: Ref<AutomationState | undefined>,
  onSettled: (run: Run, allowForeground: boolean) => void,
) {
  const byId = computed(() => new Map(state.value?.rules.map(rule => [rule.id, rule])));
  function localRule(run: Run) {
    if (run.status !== "pending") return;
    const rule = byId.value.get(run.ruleId);
    const step = rule?.steps[run.stepIndex];
    if (rule && rule.taskId === run.taskId && step && isDesktop(step.kind) && !needsConnection(rule)) return rule;
  }

  // Only the exact line after the task and desktop target is machine data.
  // Leave lookalikes in the payload visible. IPC always receives the original.
  function display(run: Run, title?: string) {
    const rule = localRule(run);
    if (!rule || !title) return run.detail;
    const prefix = `${title} · 第 ${run.stepIndex + 1}/${rule.steps.length} 步\n`;
    if (!run.detail.startsWith(prefix)) return run.detail;
    const end = run.detail.indexOf("\n", prefix.length);
    if (end < 0) return run.detail;
    const target = run.detail.slice(prefix.length, end);
    const role = / · [a-zA-Z0-9-]{1,40}$/.exec(target);
    const suffix = `」中的「${rule.steps[run.stepIndex].target}」`;
    if (!role || !target.startsWith("「") || !target.slice(0, role.index).endsWith(suffix)) return run.detail;
    return run.detail.slice(0, end + 1) + run.detail.slice(end + 1).replace(stamp, "");
  }

  const checks = shallowReactive(new Map<number, Check>());

  function current(run: Run) {
    const check = checks.get(run.id);
    return run.status === "pending" && check?.detail === run.detail ? check : undefined;
  }

  function clear() {
    checks.clear();
  }
  onBeforeUnmount(clear);

  // Ordinary polling only drops obsolete reports. Never probe the desktop
  // or remove a failure for the same pending card on a timer.
  function retain(runs: Run[]) {
    const pending = new Set(runs.filter(current).map(run => run.id));
    for (const id of checks.keys()) if (!pending.has(id)) checks.delete(id);
  }

  function review(runs: Run[]) {
    retain(runs);
    for (const run of runs) {
      if (!localRule(run)) {
        checks.delete(run.id);
        continue;
      }
      const check = {
        detail: run.detail,
        pending: true,
        foreground: current(run)?.foreground ?? (run.foregroundAvailable === true),
      };
      checks.set(run.id, check);
      reads = reads.then(async () => {
        if (current(run) !== check) return;
        let error: string | undefined;
        let foreground = check.foreground;
        try {
          // Losing foreground eligibility must not veto a verified background action.
          foreground = await automation.recheck(run);
        } catch (reason) {
          error = typeof reason === "string" && reason.trim() ? reason : "暂时无法核对窗口。";
        }
        // A newer view, even one showing the same id and text, owns a new check.
        if (current(run) !== check) return;
        if (error && !error.endsWith("（APPROVAL_EXPIRED）"))
          error += " 请恢复原窗口和标签页后点右上角刷新。";
        checks.set(run.id, { detail: run.detail, pending: false, foreground, error });
        onSettled(run, !error && foreground);
      });
    }
  }
  return { current, clear, retain, review, display };
}
