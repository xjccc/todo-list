<script lang="ts">
export interface DraftFields {
  prompt: string;
  replacing: boolean;
  direction: number;
  minutes: number | "";
}
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, toRaw, watch } from "vue";
import { needsDesktopPermission, makeStep, triggerLabel, triggers, type Proposal, type Rule } from "./automation";
import AutomationReview from "./AutomationReview.vue";
import { weeklyDraft, type TableChannel } from "./sessionSteps";
import type { AiConfig } from "./assistant";
import { desktop } from "./desktop";
import { pluginIssue, type Plugins } from "./automationPlugins";
import AutomationComposer from "./AutomationComposer.vue";
import { type Task } from "./tasks";
import AutomationLink from "./AutomationLink.vue";
import AutomationPermission from "./AutomationPermission.vue";
import AutomationStep from "./AutomationStep.vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const props = defineProps<{ plugins?: Plugins; initial: Rule; tasks: Task[]; compose: boolean; draft?: DraftFields; saving: boolean; canBind: boolean }>();
const emit = defineEmits<{
  save: [rule: Rule, expectedRevision: string | null, expectedTask: Task | null];
  share: [rule: Rule];
  cancel: [];
  dirty: [];
  modify: [];
}>();
const rule = ref<Rule>(structuredClone(props.initial));
const composer = ref<InstanceType<typeof AutomationComposer>>();
const composing = ref(props.compose);
const replacing = ref(props.draft?.replacing ?? !props.compose);
const review = ref(false);
const previewTask = shallowRef<Task>();
const task = computed(() => review.value ? previewTask.value : props.tasks.find(item => item.id === rule.value.taskId));
const triggerOptions = (Object.keys(triggers) as Rule["trigger"][]).map(value => ({ value, label: triggers[value] }));
const taskOptions = computed(() =>
  props.tasks.filter(item => !item.completed).map(item => ({ value: item.id, label: item.title })));
const timed = computed(() => rule.value.trigger === "due" || rule.value.trigger === "followUp");
const scroller = ref<HTMLElement>();
const stepsPanel = ref<HTMLElement>();
const prompt = ref(props.draft?.prompt ?? "");
const permissionRevision = ref(0);
const needsPermission = computed(() => props.plugins?.desktop && rule.value.steps.some(needsDesktopPermission));
const ai = shallowRef<AiConfig>();
const aiMessage = ref("");
const defaultService = computed(() => ai.value ? "provider" : "codex");
let request = 0;
async function readAi() {
  const current = ++request;
  ai.value = undefined;
  aiMessage.value = "正在读取 AI 设置…";
  try {
    const settings = await desktop.aiSettings();
    if (current !== request) return;
    if (settings.config.enabled && settings.credentialSaved) ai.value = settings.config;
    else aiMessage.value = "可在设置中启用 AI 助手，也可直接在本机解析。";
  } catch {
    if (current === request) aiMessage.value = "暂时无法读取 AI 设置，可在本机解析。";
  }
}
onMounted(() => {
  if (props.plugins?.session || !rule.value.taskId) void readAi();
});
function edit() {
  composing.value = false;
  replacing.value = true;
}
function startWeekly(channel: TableChannel) {
  rule.value = { ...rule.value, ...weeklyDraft(defaultService.value, channel) };
  direction.value = 0;
  edit();
  nextTick(jumpToSteps);
}
function acceptDraft(draft: Proposal, local: boolean) {
  const urlsOnly = prompt.value.trim().split(/\r?\n/).every(line => /^https:\/\/\S+$/i.test(line.trim()));
  const trigger = local && urlsOnly && task.value?.dueTime ? "due" : draft.trigger;
  rule.value = { ...rule.value, name: draft.name, steps: draft.steps, offsetMinutes: draft.offsetMinutes, trigger };
  direction.value = Math.sign(draft.offsetMinutes);
  minutes.value = Math.abs(draft.offsetMinutes) || 30;
  edit();
  preview();
}
const direction = ref(props.draft?.direction ?? Math.sign(rule.value.offsetMinutes));
const minutes = ref<number | "">(props.draft?.minutes ?? (Math.abs(rule.value.offsetMinutes) || 30));
// Resume in the editor. Task snapshots, connection revisions and preflight results expire on leaving.
function snapshot() {
  return {
    initial: structuredClone(toRaw(rule.value)), compose: composing.value,
    draft: { prompt: prompt.value, replacing: replacing.value, direction: direction.value, minutes: minutes.value },
  };
}
defineExpose({ snapshot, generating: computed(() => composer.value?.busy) });
const schedule = computed(() => triggerLabel(rule.value, task.value));
watch([direction, minutes, timed], () => {
  rule.value.offsetMinutes = timed.value ? direction.value * Number(minutes.value) : 0;
});
const invalidField = ref("");
watch([rule, prompt], () => {
  invalidField.value = "";
  emit("dirty");
}, { deep: true });
// Native validation stops submit before preview() runs. Keep the first
// failure visible even when the webview doesn't display its validation bubble.
function showInvalid(event: Event) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  if (!stepsPanel.value?.contains(field)) return;
  event.preventDefault();
  if (field.form?.querySelector(":invalid") !== field) return;
  const group = field.closest("section[aria-label]")?.getAttribute("aria-label");
  const label = field.getAttribute("aria-label") || field.labels?.[0]?.textContent?.trim() || "当前字段";
  const detail = field.validity.valueMissing ? "请填写" + label
    : field.type === "url" ? "请粘贴完整的" + label + "，不含说明文字"
    : "请检查" + label + "的格式或范围";
  invalidField.value = group ? group + " · " + detail : detail;
  nextTick(() => {
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  });
}
const reason = computed(() => {
  const draft = rule.value;
  if (!draft.name.trim()) return "请填写操作名称";
  if (draft.enabled && (!task.value || task.value.completed)) return "任务已完成或删除，可停用或返回删除操作。";
  if (draft.enabled && draft.trigger === "due" && !task.value?.dueTime) return "请先设置截止时分，或更换触发方式。";
  if (draft.enabled && draft.trigger === "followUp" && !task.value?.schedule?.waitingUntil) return "请先设置跟进时间，或更换触发方式。";
  if (timed.value && direction.value && (!minutes.value || !Number.isInteger(minutes.value) || minutes.value > 10080 || minutes.value < 1)) return "请输入 1 至 10080 的整数分钟。";
  if (draft.requireStatus && !draft.workitemId) return "状态条件需要关联云效工作项。";
  const inactive = pluginIssue(props.plugins, draft.steps);
  if (draft.enabled && inactive) return inactive;
  const finish = draft.steps.findIndex(step => step.kind === "finish");
  if (finish >= 0) {
    if (finish !== draft.steps.length - 1) return "请将完成待办放在最后一步。";
    if (!draft.workitemId || !draft.requireStatus) return "完成待办前需要关联云效工作项并填写状态。";
    if (draft.trigger === "complete") return "按云效状态完成待办需更换触发方式。";
  }
  return "";
});
function preview() {
  previewTask.value = task.value && structuredClone(toRaw(task.value));
  review.value = true;
}
function modify() {
  review.value = false;
  emit("modify");
}
function jumpToSteps() {
  stepsPanel.value?.focus({ preventScroll: true });
  stepsPanel.value?.scrollIntoView({ block: "start" });
}
function move(index: number, delta: number) {
  const steps = rule.value.steps;
  const [step] = steps.splice(index, 1);
  steps.splice(index + delta, 0, step);
}
function add() {
  rule.value.steps.push(makeStep("openUrl"));
  nextTick(() => scroller.value?.scrollTo(0, scroller.value.scrollHeight));
}
function confirm(revision: string | null) {
  if (reason.value || props.saving || !review.value) return;
  emit("save", toRaw(rule.value), revision, rule.value.enabled ? previewTask.value ?? null : null);
}
</script>

<template>
  <AutomationComposer v-if="composing" ref="composer" :plugins="plugins" v-model="prompt" :replacing="replacing"
    :template-mode="!rule.taskId" :ai="ai" :ai-message="aiMessage" @read-ai="readAi"
    @edit="edit" @weekly="startWeekly" @draft="acceptDraft">
    <UiSelect v-if="canBind" v-model="rule.taskId" label="绑定待办" :options="taskOptions"/>
    <div v-else class="subject"><UiIcon name="check-square" :size="15"/> {{ rule.taskId ? task?.title || "原待办已移除" : "操作模板" }}</div>
  </AutomationComposer>
  <AutomationReview v-else-if="review" :plugins="plugins" v-model="rule" :task="previewTask" :reason="reason" :saving="saving"
    @modify="modify" @save="confirm" @share="emit('share', $event)"/>
  <form v-else class="editor" @submit.prevent="!saving && !reason && preview()" @invalid.capture="showInvalid">
    <div ref="scroller" class="panel-scroll" :inert="saving">
      <div class="row">
        <button type="button" class="jump" @click="composing=true"><UiIcon name="edit" :size="14"/> 重新描述</button>
        <button class="jump" type="button" @click="jumpToSteps">编辑步骤（{{ rule.steps.length }}）<UiIcon name="arrow-down" :size="14"/></button>
      </div>
      <section>
        <label v-if="canBind">绑定待办
          <UiSelect v-model="rule.taskId" label="绑定待办" :options="taskOptions"/>
        </label>
        <strong v-else>{{ rule.taskId ? task?.title || "原待办已移除" : "操作模板" }}</strong>
        <label>操作名称<input v-model.trim="rule.name" maxlength="80" required></label>
        <div class="trigger">
          <span><UiIcon name="clock" :size="16"/> 触发方式</span>
          <UiSelect label="触发方式" v-model="rule.trigger" :options="triggerOptions"/>
        </div>
        <template v-if="timed">
          <div class="segments" role="group" aria-label="调整触发时间">
            <button v-for="(label, i) in ['提前','准时','延后']" :key="label" type="button" :aria-pressed="direction===i-1"
              @click="direction=i-1">{{ label }}</button>
          </div>
          <div v-if="direction" class="offset">
            <input type="number" aria-label="相差分钟" min="1" max="10080" step="1" v-model.number="minutes" required> 分钟
          </div>
          <p v-if="!reason">{{ schedule }}</p>
        </template>
        <label class="checklabel" v-if="rule.taskId"><input class="switch" type="checkbox" v-model="rule.enabled">启用操作</label>
      </section>
      <AutomationLink v-model:workitem-id="rule.workitemId" v-model:require-status="rule.requireStatus"/>
      <div ref="stepsPanel" class="steps" tabindex="-1" role="group" aria-label="操作步骤">
        <AutomationPermission v-if="needsPermission" @recheck="permissionRevision++"/>
        <AutomationStep v-for="(_, index) in rule.steps" :key="index" v-model="rule.steps[index]" :task-id="rule.taskId"
          :plugins="plugins" :default-service="defaultService" :permission-revision="permissionRevision" :previous="rule.steps[index - 1]?.kind" :index="index" :count="rule.steps.length"
          :linked="!!rule.workitemId || rule.steps.slice(0, index).some(s => s.kind === 'createWorkitem')" @move="move(index, $event)"
          @remove="rule.steps.splice(index, 1)" />
      </div>
      <button v-if="rule.steps.length<8" type="button" class="add" @click="add"><UiIcon name="plus" :size="15"/> 添加下一步</button>
    </div>
    <p role="alert" v-if="reason || invalidField" class="panel-error">{{ reason || invalidField }}</p>
    <footer>
      <button type="button" :disabled="saving" @click="emit('cancel')">取消</button>
      <button type="button" v-if="!rule.taskId" :disabled="saving" @click="$event.detail <= 1 && emit('share', rule)">复制模板</button>
      <button type="submit" class="primary" :disabled="saving || !!reason">预览操作</button>
    </footer>
  </form>
</template>

<style scoped>
.editor { display: flex; flex-direction: column; min-height: 0; gap: 7px; }
.panel-error { flex: none; padding-block: 5px; }
.trigger, .offset, .row { display: flex; align-items: center; gap: 7px; justify-content: space-between; }
.trigger .select-trigger { flex: .8; }
.offset { justify-content: flex-end; }
.offset input { width: 93px; }
.jump { padding: 4px; color: var(--brand-ink); font-size: 12px; }
.subject { color: var(--brand-ink); }
.steps { display: grid; gap: 9px; grid-template-columns: minmax(0, 1fr); }
.add { flex: none; color: var(--brand-ink); }
</style>
