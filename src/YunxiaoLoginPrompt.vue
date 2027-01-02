<script lang="ts">
// A retry receives a new run ID but keeps the same step and scheduled time.
// Remember only identifiers, never the work item, credentials or description.
const seen = new Set<number>();
const retried = new Set<string>();
</script>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { automation, type AutomationState, type Run } from "./automation";
import type { LoginResult } from "./actionResults";
import { useActivationGuard } from "./useActivationGuard";
import type { Task } from "./tasks";

const props = defineProps<{
  tasks: Task[];
  listing?: AutomationState;
  signals?: LoginResult[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ resumed: [id: number]; refresh: []; changed: [] }>();
const active = shallowRef<Run>();
const pending = ref<"login" | "resume">();
const message = ref("");
const failed = ref(false);
const { locked, guard } = useActivationGuard();
const blocked = computed(() => locked.value || !!pending.value || props.disabled);

watch(active, () => emit("changed"));

function eligible(run: Run) {
  return run.loginRequired === true && run.canResume === true && run.status === "failed"
    && props.tasks.some(t => t.id === run.taskId && !t.completed);
}
function key(run: Run) {
  if (run.groupId && Number.isSafeInteger(run.groupId) && run.groupId > 0)
    return JSON.stringify([run.ruleId, run.groupId, run.stepIndex]);
  return JSON.stringify([run.ruleId, run.taskId, run.scheduledAt, run.stepIndex]);
}
function show(run: Run) {
  if (pending.value || !eligible(run)) return;
  seen.add(run.id);
  active.value = run;
  message.value = "";
  failed.value = false;
  guard();
}
defineExpose({
  open(run: Run) {
    if (!props.disabled && props.listing?.runs.includes(run)) show(run);
  },
  active,
});

// The main window reads full records only for a native login failure signal.
// While the center is open use its already refreshed snapshot instead.
watch(() => [props.listing, props.signals, props.tasks] as const, async ([listing, signals], _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  if (!listing && !signals?.some(s => s.runId === active.value?.id || !seen.has(s.runId))) {
    active.value = undefined;
    return;
  }
  const data = listing ?? await automation.list().catch(() => undefined);
  if (stale || !data) return;
  const candidates = data.runs.filter(run => eligible(run) && (listing || signals?.some(s =>
    run.id === s.runId && run.stepIndex === s.stepIndex && run.name === s.name)));
  const previous = active.value;
  if (previous && candidates.some(r => r.id === previous.id && r.detail === previous.detail && key(r) === key(previous))) return;
  active.value = undefined;
  for (const run of candidates) {
    if (seen.has(run.id)) continue;
    if (retried.has(key(run))) { seen.add(run.id); continue; }
    show(run);
    break;
  }
}, { immediate: true });

async function act(action: "login" | "resume", event: MouseEvent) {
  const run = active.value;
  if (!run || blocked.value || event.detail > 1 || !eligible(run)) return;
  pending.value = action;
  failed.value = false;
  message.value = "";
  try {
    if (action === "login") {
      await automation.login(run);
      message.value = "请在 Chrome 完成登录，再回来点「已登录，继续」。";
    } else {
      retried.add(key(run));
      await automation.resume(run);
      active.value = undefined;
      emit("resumed", run.id);
    }
  } catch (reason) {
    failed.value = true;
    message.value = typeof reason === "string" && reason.trim() ? reason : "请在执行记录中核对当前状态。";
    emit("refresh");
  } finally {
    pending.value = undefined;
    guard();
  }
}
</script>

<template>
  <aside v-if="active" class="login-prompt" role="dialog" aria-label="云效需要登录" aria-modal="false">
    <strong>云效需要登录</strong>
    <span class="subject">{{ active.name }} · 第 {{ active.stepIndex+1 }} 步</span>
    <span :role="failed ? 'alert' : 'status'" :class="{ error: failed }">{{ message || "请在 Chrome 登录云效。继续时会重新核对，写入前仍需确认。" }}</span>
    <div class="choices">
      <button type="button" :disabled="blocked" @click="active=undefined">稍后处理</button>
      <button type="button" :disabled="blocked" @click="act('login', $event)">去登录</button>
      <button type="button" class="primary" :disabled="blocked" @click="act('resume', $event)">已登录，继续</button>
    </div>
  </aside>
</template>

<style scoped>
.login-prompt { display:grid; gap:5px; flex:none; padding:10px; max-height:54vh; overflow:auto;
  color:var(--text); background:var(--surface); border:1px solid var(--selection-border);
  border-radius:12px; box-shadow:0 3px 12px var(--hairline); font-size:12px; line-height:1.45; overflow-wrap:anywhere; }
.login-prompt strong { font-size:14px; }
.subject { color:var(--muted); }
.error { color:var(--danger); }
.choices { display:grid; grid-template-columns:1fr 1fr 1.5fr; gap:4px; margin-top:3px; }
.choices button { min-height:32px; padding:4px; font-size:12px; }
.choices button:not(.primary) { background:var(--soft); color:var(--brand-ink); }
@media(max-height:380px){ .login-prompt { padding:7px; gap:3px; } }
</style>
