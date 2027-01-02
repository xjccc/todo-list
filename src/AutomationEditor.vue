<script lang="ts">
import type { ImageRejection } from "./automationImage";
export interface DraftFields {
  prompt: string;
  image?: string;
  imageRejection?: ImageRejection;
  replacing: boolean;
  direction: number;
  minutes: number | "";
}
</script>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, toRaw, watch } from "vue";
import { actions, backgroundIssue, isFeishuEdit, needsDesktopPermission, makeStep, triggerLabel, triggers, yunxiaoEditIssue, type Proposal, type Rule, type Step } from "./automation";
import { browserStepIssue } from "./browserTask";
import AutomationReview from "./AutomationReview.vue";
import { builtinDraft, defaultTableChannel, feishuEditRuleIssue } from "./sessionSteps";
import { pluginIssue, type Plugins } from "./automationPlugins";
import AutomationComposer from "./AutomationComposer.vue";
import { type Task } from "./tasks";
import AutomationLink from "./AutomationLink.vue";
import AutomationPermission from "./AutomationPermission.vue";
import AutomationStep from "./AutomationStep.vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const props = defineProps<{ plugins?: Plugins; aiReady: boolean; initial: Rule; tasks: Task[]; compose: boolean; draft?: DraftFields; saving: boolean; canBind: boolean }>();
const emit = defineEmits<{
  save: [rule: Rule, expectedRevision: string | null, expectedTask: Task | null, runNow?: boolean];
  share: [rule: Rule];
  dirty: [];
  modify: [];
}>();
const rule = ref<Rule>(structuredClone(props.initial));
const composer = ref<InstanceType<typeof AutomationComposer>>();
const composing = ref(props.compose);
const replacing = ref(props.draft?.replacing ?? !props.compose);
const backgroundOnly = computed({
  get: () => rule.value.backgroundOnly === true,
  set(enabled: boolean) {
    rule.value.backgroundOnly = enabled;
    // Only a fresh description has a replaceable placeholder. Preserve a
    // user's steps, even if a foreground action now blocks the preview.
    if (composing.value && !replacing.value) {
      rule.value.steps = [makeStep(enabled ? "ai" : "openUrl")];
    } else if (enabled) {
      for (const step of rule.value.steps) step.confirm = true;
    }
  },
});
const review = ref(false);
const previewTask = shallowRef<Task>();
const task = computed(() => review.value ? previewTask.value : props.tasks.find(item => item.id === rule.value.taskId));
const triggerOptions = (Object.keys(triggers) as Rule["trigger"][]).map(value => ({ value, label: triggers[value] }));
const taskOptions = computed(() => [
  { value: "", label: "请选择未完成的待办", disabled: true },
  ...props.tasks.filter(item => !item.completed).map(item => ({ value: item.id, label: item.title })),
]);
const templateMode = computed(() => !props.canBind && !rule.value.taskId);
function bindTask(id: string) {
  if (!props.canBind || !props.tasks.some(task => task.id === id && !task.completed)) return;
  if (!rule.value.taskId) rule.value.enabled = true;
  rule.value.taskId = id;
}
const fixedTable = computed(() => rule.value.steps.length === 1 && rule.value.steps[0].kind === "feishuTable"
  && rule.value.steps[0].via === "chrome");
const editingTable = computed(() => rule.value.steps.some(step => isFeishuEdit(step.kind)));
const singleStep = computed(() => fixedTable.value || editingTable.value);
const manualOnly = computed(() => singleStep.value || rule.value.steps.some(step => step.kind === "yunxiaoEdit"));
function updateStep(index: number, step: Step) {
  rule.value.steps[index] = step;
  if (step.kind === "yunxiaoEdit" || singleStep.value) {
    rule.value.trigger = "manual";
    rule.value.offsetMinutes = direction.value = 0;
  }
}
const timed = computed(() => rule.value.trigger === "due" || rule.value.trigger === "followUp");
const scroller = ref<HTMLElement>();
const stepsPanel = ref<HTMLElement>();
const prompt = ref(props.draft?.prompt ?? "");
// The attachment belongs to this in-memory draft only, never the saved rule.
const image = ref(props.draft?.image ?? "");
const imageRejection = shallowRef(props.draft?.imageRejection);
const permissionRevision = ref(0);
const needsPermission = computed(() => props.plugins?.desktop && rule.value.steps.some(needsDesktopPermission));
const defaultService = computed(() => props.aiReady ? "provider" : "codex");
function edit() {
  composing.value = false;
  replacing.value = true;
}
function startProposal(proposal: Proposal) {
  rule.value = { ...rule.value, ...proposal };
  direction.value = 0;
  edit();
  nextTick(jumpToSteps);
}
function acceptDraft(draft: Proposal, local: boolean) {
  const urlsOnly = prompt.value.trim().split(/\r?\n/).every(line => /^https:\/\/\S+$/i.test(line.trim()));
  const trigger = local && urlsOnly && task.value?.dueTime && draft.steps.every(step => step.kind === "openUrl") ? "due" : draft.trigger;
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
    draft: {
      prompt: prompt.value, image: image.value, imageRejection: imageRejection.value,
      replacing: replacing.value, direction: direction.value, minutes: minutes.value,
    },
  };
}
defineExpose({ snapshot, generating: computed(() => composer.value?.busy) });
const schedule = computed(() => triggerLabel(rule.value, task.value));
watch([direction, minutes, timed], () => {
  rule.value.offsetMinutes = timed.value ? direction.value * Number(minutes.value) : 0;
});
const invalidField = ref("");
watch([rule, prompt, image], () => {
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
  if (draft.backgroundOnly) {
    const problem = backgroundIssue(draft.steps);
    if (problem) return problem;
  }
  if (!draft.name.trim()) return "请填写操作名称";
  if (props.canBind && !rule.value.taskId) return taskOptions.value.length > 1
    ? "请选择要绑定的待办。" : "请先用「快速录入」创建本地待办，再选择绑定。";
  if (templateMode.value && editingTable.value) return "请直接在待办上编辑飞书表格，不能存为模板。";
  const editIssue = feishuEditRuleIssue(draft);
  if (editIssue) return editIssue;
  if (draft.steps.some(step => step.kind === "feishuTable" && step.text)
    && (!fixedTable.value || draft.workitemId)) return "固定内容填表仅支持单步 Chrome 操作，不能关联云效工作项。";
  if (manualOnly.value && (draft.trigger !== "manual" || draft.offsetMinutes !== 0))
    return fixedTable.value ? "固定内容填表仅支持手动执行。" : "云效编辑仅支持手动执行。";
  for (const [index, step] of draft.steps.entries()) {
    if (step.kind === "browser" && !draft.backgroundOnly) return "Chrome 后台网页需要开启「仅后台操作」。";
    const problem = browserStepIssue(step, draft.steps[index - 1]?.kind) || yunxiaoEditIssue(step);
    if (problem) return "第 " + (index + 1) + " 步 · " + problem;
  }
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
  rule.value.steps.push(makeStep(rule.value.backgroundOnly ? "ai" : "openUrl"));
  nextTick(() => scroller.value?.scrollTo(0, scroller.value.scrollHeight));
}
function confirm(revision: string | null, runNow = false) {
  if (reason.value || props.saving || !review.value) return;
  emit("save", toRaw(rule.value), revision, rule.value.enabled ? previewTask.value ?? null : null, runNow);
}
</script>

<template>
  <AutomationComposer v-if="composing" ref="composer" :background-only="backgroundOnly" :plugins="plugins" v-model="prompt" v-model:image="image"
    v-model:image-rejection="imageRejection" :replacing="replacing" :template-mode="templateMode"
    @edit="edit" @draft="acceptDraft" @link="startProposal"
    @yunxiao="startProposal({ name: actions.yunxiaoEdit, trigger: 'manual', offsetMinutes: 0, steps: [makeStep('yunxiaoEdit')] })"
    @builtin="startProposal(builtinDraft($event, 'provider', defaultTableChannel()))">
    <div class="row">
      <UiSelect v-if="canBind" :model-value="rule.taskId" @update:model-value="bindTask" label="绑定待办" :options="taskOptions"/>
      <span v-else class="subject">{{ rule.taskId ? task?.title || "原待办已移除" : "操作模板" }}</span>
      <label class="checklabel mode" title="开启后不切换窗口，不模拟鼠键，不读写剪贴板">
        <input class="switch" type="checkbox" v-model="backgroundOnly">仅后台操作
      </label>
    </div>
    <p v-if="canBind && taskOptions.length===1">请先用「快速录入」创建本地待办，再选择绑定。</p>
  </AutomationComposer>
  <AutomationReview v-else-if="review" :plugins="plugins" v-model="rule" :template-mode="templateMode" :task="previewTask" :reason="reason" :saving="saving"
    @modify="modify" @save="confirm" @share="emit('share', $event)"/>
  <form v-else class="editor" @submit.prevent="!saving && !reason && preview()" @invalid.capture="showInvalid">
    <div ref="scroller" class="panel-scroll" :inert="saving">
      <div class="row">
        <button type="button" class="jump" @click="composing=true"><UiIcon name="edit" :size="14"/> 重新描述</button>
        <button class="jump" type="button" @click="jumpToSteps">跳至步骤（{{ rule.steps.length }}）<UiIcon name="arrow-down" :size="14"/></button>
      </div>
      <section>
        <div class="row">
          <label class="checklabel mode"><input class="switch" type="checkbox" v-model="backgroundOnly">仅后台操作</label>
          <small :class="backgroundOnly ? 'subject' : 'warning'">{{ backgroundOnly ? "不切窗，逐步确认" : "可授权前台操作" }}</small>
        </div>
        <label v-if="canBind">绑定待办
          <UiSelect :model-value="rule.taskId" @update:model-value="bindTask" label="绑定待办" :options="taskOptions"/>
        </label>
        <strong v-else>{{ rule.taskId ? task?.title || "原待办已移除" : "操作模板" }}</strong>
        <label>操作名称<input v-model.trim="rule.name" maxlength="80" required></label>
        <div class="trigger">
          <span><UiIcon name="clock" :size="16"/> 触发方式</span>
          <UiSelect label="触发方式" v-model="rule.trigger" :options="manualOnly ? triggerOptions.filter(t => t.value==='manual') : triggerOptions"
            :disabled="manualOnly && rule.trigger==='manual'"/>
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
      <AutomationLink v-if="!singleStep || rule.workitemId || rule.requireStatus" v-model:workitem-id="rule.workitemId" v-model:require-status="rule.requireStatus"/>
      <div ref="stepsPanel" class="steps" tabindex="-1" role="group" aria-label="操作步骤">
        <button v-if="!templateMode && plugins?.feishu && rule.steps.length===1 && (rule.steps[0].kind==='openUrl' && !rule.steps[0].url
          || rule.steps[0].kind==='ai' && rule.steps[0].text===makeStep('ai').text)"
          type="button" class="add" @click="startProposal(builtinDraft('fixed', 'provider', 'chrome'))">
          <UiIcon name="rows" :size="14"/> 固定内容填表
        </button>
        <AutomationPermission v-if="needsPermission" @recheck="permissionRevision++"/>
        <AutomationStep v-for="(step, index) in rule.steps" :key="index" :model-value="step" @update:model-value="updateStep(index, $event)" :task-id="rule.taskId"
          :background-only="rule.backgroundOnly" :plugins="plugins" :template-mode="templateMode" :default-service="defaultService" :permission-revision="permissionRevision" :previous="rule.steps[index - 1]?.kind" :index="index" :count="rule.steps.length"
          :linked="!!rule.workitemId || rule.steps.slice(0, index).some(s => s.kind === 'createWorkitem')" @move="move(index, $event)"
          @remove="rule.steps.splice(index, 1)" />
      </div>
      <button v-if="!singleStep && rule.steps.length<8" type="button" class="add" @click="add"><UiIcon name="plus" :size="15"/> 添加下一步</button>
    </div>
    <p role="alert" v-if="reason || invalidField" class="panel-error">{{ reason || invalidField }}</p>
    <footer>
      <button type="button" v-if="templateMode && !editingTable" :disabled="saving" @click="$event.detail <= 1 && emit('share', rule)">复制模板</button>
      <button type="submit" class="primary" :disabled="saving || !!reason">预览操作</button>
    </footer>
  </form>
</template>

<style scoped>
.mode { flex: none; font-size: 12px; gap: 5px; }
.editor { display: flex; flex-direction: column; min-height: 0; gap: 7px; }
.panel-error { flex: none; padding-block: 5px; }
.trigger, .offset, .row { display: flex; align-items: center; gap: 7px; justify-content: space-between; }
.trigger .select-trigger { flex: .8; }
.offset { justify-content: flex-end; }
.offset input { width: 93px; }
.jump { padding: 4px; color: var(--brand-ink); font-size: 12px; }
.subject { color: var(--muted); min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.steps { display: grid; gap: 9px; grid-template-columns: minmax(0, 1fr); }
.add { flex: none; color: var(--brand-ink); }
</style>
