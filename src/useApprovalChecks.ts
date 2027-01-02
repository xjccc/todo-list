import { computed, onBeforeUnmount, shallowReactive, type Ref } from "vue";
import { automation, isDesktop, needsConnection, type AutomationState, type Run, type Step } from "./automation";
import { desktopStep } from "./desktopSteps";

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

// Remove only the expected binding immediately after a matching target.
// Retain every occurrence of the same text in the user's payload.
function displayBody(step: Step, target: string, body: string) {
  const owner = `「${step.app}」`;
  if (step.kind === "appScreenshot" || step.kind === "appSurfaces")
    return target === owner + "当前窗口" ? body.replace(stamp, "") : body;
  const scope = desktopStep(step.kind)?.target;
  if (scope === "window" && target.startsWith(owner + " · "))
    return body.replace(/^窗口校验码 [a-f0-9]{24}\n/, "");
  if (scope === "notification" || step.kind === "appDismissAll") {
    const prefix = owner + "通知 · ";
    if (!target.startsWith(prefix)) return body;
    const name = target.slice(prefix.length);
    const matches = scope === "notification" ? name === `「${step.target}」` : /^全部 \d+ 条$/.test(name);
    return matches ? body.replace(/^通知校验码 [a-f0-9]{24}\n/, "") : body;
  }
  if (scope !== "control" || !stamp.test(body)) return body;
  const role = / · [a-zA-Z0-9-]{1,40}$/.exec(target);
  if (!role || !target.startsWith("「") || !target.slice(0, role.index).endsWith(`」中的「${step.target}」`)) return body;
  const content = body.replace(stamp, "");
  return step.kind === "appClear" ? content.replace(/^(将清空 \d+ 个字符) · [a-f0-9]{24}\n/, "$1\n") : content;
}

export function useApprovalChecks(
  state: Ref<AutomationState | undefined>,
  onSettled: (run: Run, allowForeground: boolean) => void,
) {
  const byId = computed(() => new Map(state.value?.rules.map(rule => [rule.id, rule])));
  function localRule(run: Run) {
    const rule = byId.value.get(run.ruleId);
    const step = rule?.steps[run.stepIndex];
    if (rule && rule.taskId === run.taskId && step && isDesktop(step.kind) && !needsConnection(rule)) return rule;
  }

  // IPC always receives the original detail.
  function display(run: Run, title?: string) {
    const rule = localRule(run);
    if (!rule || !title) return run.detail;
    const prefix = `${title} · 第 ${run.stepIndex + 1}/${rule.steps.length} 步\n`;
    if (!run.detail.startsWith(prefix)) return run.detail;
    const end = run.detail.indexOf("\n", prefix.length);
    if (end < 0) return run.detail;
    const target = run.detail.slice(prefix.length, end);
    return run.detail.slice(0, end + 1) + displayBody(rule.steps[run.stepIndex], target, run.detail.slice(end + 1));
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
      if (run.status !== "pending" || !localRule(run)) {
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
