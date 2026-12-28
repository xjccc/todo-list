<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, toRaw, watch } from "vue";
import { actions, automation, isDesktop, makeStep, missingConnections, needsConnection, triggerLabel, triggers,
  type DesktopCheck, type Profile, type Proposal, type Rule } from "./automation";
import AutomationChoices from "./AutomationChoices.vue";
import AutomationComposer from "./AutomationComposer.vue";
import { type Task } from "./tasks";
import AutomationLink from "./AutomationLink.vue";
import AutomationPermission from "./AutomationPermission.vue";
import AutomationStep from "./AutomationStep.vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const props = defineProps<{ initial: Rule; tasks: Task[]; compose: boolean; saving: boolean; canBind: boolean }>();
const emit = defineEmits<{
  save: [rule: Rule, expectedRevision: string | null, expectedTask: Task | null];
  cancel: [];
  dirty: [];
  modify: [];
}>();
const rule = ref<Rule>(structuredClone(props.initial));
const composing = ref(props.compose);
const replacing = ref(!props.compose);
const form = ref<HTMLFormElement>();
const review = ref(false);
const previewTask = shallowRef<Task>();
const task = computed(() => review.value ? previewTask.value : props.tasks.find(item => item.id === rule.value.taskId));
const triggerOptions = (Object.keys(triggers) as Rule["trigger"][]).map(value => ({ value, label: triggers[value] }));
const taskOptions = computed(() =>
  props.tasks.filter(item => !item.completed).map(item => ({ value: item.id, label: item.title })));
const timed = computed(() => rule.value.trigger === "due" || rule.value.trigger === "followUp");
const scroller = ref<HTMLElement>();
const stepsPanel = ref<HTMLElement>();
const profile = ref<Profile>();
const reading = ref(false);
const profileIssue = ref("");
const prompt = ref("");
const message = ref("");
const checking = ref(false);
const appStatus = ref("");
const checks = shallowRef<(DesktopCheck | undefined)[]>([]);
const permissionRevision = ref(0);
const hasDesktop = computed(() => rule.value.steps.some(step => isDesktop(step.kind)));
function resetAppCheck() {
  permissionRevision.value++;
  checks.value = [];
  appStatus.value = "";
}
function selectApp(index: number, identifier: string) {
  if (!checks.value[index]?.choices.some(option => option.identifier === identifier)) return;
  rule.value.steps[index].app = identifier;
  resetAppCheck();
  appStatus.value = "已选择应用，请重新预检。";
}
async function checkApps() {
  if (checking.value || props.saving) return;
  resetAppCheck();
  const current = permissionRevision.value;
  checking.value = true;
  try {
    const results = await automation.desktopPreflight(rule.value.steps);
    if (current !== permissionRevision.value) return;
    checks.value = results;
    const failed = results.findIndex(result => result && !result.ready);
    appStatus.value = failed < 0 ? "预检通过，执行时会再次核对。" : `第 ${failed + 1} 步未就绪，请查看下方详情。`;
  } catch (reason) {
    if (current === permissionRevision.value) appStatus.value = String(reason);
  }
  finally { checking.value = false; }
}
function edit() {
  composing.value = false;
  replacing.value = true;
  message.value = "";
}
async function acceptDraft(draft: Proposal, local: boolean) {
  const urlsOnly = prompt.value.trim().split(/\r?\n/).every(line => /^https:\/\/\S+$/i.test(line.trim()));
  const trigger = local && urlsOnly && task.value?.dueTime ? "due" : draft.trigger;
  rule.value = { ...rule.value, ...draft, trigger };
  direction.value = Math.sign(draft.offsetMinutes);
  minutes.value = Math.abs(draft.offsetMinutes) || 30;
  edit();
  await nextTick();
  if (local && !reason.value && form.value?.checkValidity()) await submit();
  else message.value = "已填入建议，请核对所有步骤并补全参数。";
}
const direction = ref(Math.sign(rule.value.offsetMinutes));
const minutes = ref<number | "">(Math.abs(rule.value.offsetMinutes) || 30);
const schedule = computed(() => triggerLabel(rule.value, task.value));
watch([direction, minutes, timed], () => {
  rule.value.offsetMinutes = timed.value ? direction.value * Number(minutes.value) : 0;
});
watch([rule, prompt], () => emit("dirty"), { deep: true });
const outgoing = computed(() => rule.value.steps.filter(step =>
  ["wecom", "webhook", "ai", "createWorkitem", "pipeline"].includes(step.kind)));
const reason = computed(() => {
  const draft = rule.value;
  if (!draft.name.trim()) return "请填写操作名称";
  if (draft.enabled && (!task.value || task.value.completed)) return "任务已完成或删除，可停用或返回删除操作。";
  if (draft.enabled && draft.trigger === "due" && !task.value?.dueTime) return "请先设置截止时分，或更换触发方式。";
  if (draft.enabled && draft.trigger === "followUp" && !task.value?.schedule?.waitingUntil) return "请先设置跟进时间，或更换触发方式。";
  if (timed.value && direction.value && (!minutes.value || !Number.isInteger(minutes.value) || minutes.value > 10080 || minutes.value < 1)) return "请输入 1 至 10080 的整数分钟。";
  if (draft.requireStatus && !draft.workitemId) return "状态条件需要关联云效工作项。";
  const finish = draft.steps.findIndex(step => step.kind === "finish");
  if (finish >= 0) {
    if (finish !== draft.steps.length - 1) return "请将完成待办放在最后一步。";
    if (!draft.workitemId || !draft.requireStatus) return "完成待办前需要关联云效工作项并填写状态。";
    if (draft.trigger === "complete") return "按云效状态完成待办需更换触发方式。";
  }
  if (review.value && profile.value) {
    const missing = missingConnections(draft, profile.value);
    if (missing.length) return "请配置" + missing.join("、") + "。可先停用并保存，再到「连接」设置。";
  }
  return "";
});
function mode(value: boolean) {
  resetAppCheck();
  if (value) previewTask.value = task.value && structuredClone(toRaw(task.value));
  review.value = value;
  if (!value) emit("modify");
  nextTick(() => scroller.value?.scrollTo(0, 0));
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
async function submit() {
  if (reason.value || props.saving || review.value || reading.value) return;
  profileIssue.value = "";
  profile.value = undefined;
  if (rule.value.enabled && needsConnection(rule.value)) {
    reading.value = true;
    try { profile.value = await automation.profile(); }
    catch (reason) { profileIssue.value = String(reason); return; }
    finally { reading.value = false; }
  }
  mode(true);
}
function confirm() {
  if (reason.value || props.saving || checking.value || !review.value) return;
  emit("save", toRaw(rule.value), profile.value?.revision ?? null, rule.value.enabled ? previewTask.value ?? null : null);
}
function sample(value: string) {
  return value.replace(/\{\{待办\.(标题|截止时间)\}\}/g, (token, key: string) => {
    if (!task.value) return token;
    return key === "标题" ? task.value.title : [task.value.dueDate, task.value.dueTime].filter(Boolean).join(" ") || "无截止时间";
  });
}
</script>

<template>
  <AutomationComposer v-if="composing" v-model="prompt" :replacing="replacing" @edit="edit" @draft="acceptDraft">
    <UiSelect v-if="canBind" v-model="rule.taskId" label="绑定待办" :options="taskOptions"/>
    <div v-else class="subject"><UiIcon name="check-square" :size="15"/> {{ rule.taskId ? task?.title || "原待办已移除" : "操作模板" }}</div>
  </AutomationComposer>
  <form ref="form" v-else class="editor" @submit.prevent="submit">
    <div ref="scroller" class="panel-scroll" :inert="reading || saving">
      <template v-if="!review">
        <div class="row">
          <button type="button" class="jump" @click="composing=true"><UiIcon name="edit" :size="14"/> 重新描述</button>
          <button class="jump" type="button" @click="jumpToSteps">编辑步骤（{{ rule.steps.length }}）<UiIcon name="arrow-down" :size="14"/></button>
        </div>
        <p v-if="message" role="status">{{ message }}</p>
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
      </template>
      <template v-else>
        <section class="preview">
          <div class="row">
            <strong>{{ rule.name }}</strong>
            <span>{{ rule.steps.length }} 步</span>
          </div>
          <p>{{ rule.taskId ? task?.title || "原待办已移除" : "仅存为模板" }}</p>
          <p>{{ schedule }}{{ rule.taskId && !rule.enabled ? " · 已停用" : "" }}</p>
          <p v-if="outgoing.length" class="warning">以下步骤会向外部服务发送数据，请核对目标和内容。{{ outgoing.map(step => actions[step.kind]).join("、") }}</p>
          <p v-if="rule.workitemId">工作项 {{ rule.workitemId }}{{ rule.requireStatus ? " · 仅 " + rule.requireStatus : "" }}</p>
          <p v-if="profile?.organizationId && (rule.workitemId || rule.steps.some(s => s.kind==='pipeline' || s.kind==='createWorkitem'))">云效组织 {{ profile.organizationId }}</p>
          <p v-if="profile && rule.steps.some(s=>s.kind==='wecom')">企微机器人{{ profile.hasWecom ? '已配置' : '未配置' }}</p>
          <p v-if="profile && rule.steps.some(s=>s.kind==='webhook')">Webhook {{ profile.hasWebhook ? '已配置' : '未配置' }}</p>
        </section>
      </template>
      <div ref="stepsPanel" class="steps" tabindex="-1" role="group" aria-label="操作步骤">
        <AutomationPermission v-if="hasDesktop" @recheck="resetAppCheck"/>
        <template v-if="!review">
          <AutomationStep v-for="(_, index) in rule.steps" :key="index" v-model="rule.steps[index]"
            :permission-revision="permissionRevision" :index="index" :count="rule.steps.length"
            :linked="!!rule.workitemId || rule.steps.slice(0, index).some(s => s.kind === 'createWorkitem')" @move="move(index, $event)"
            @remove="rule.steps.splice(index, 1)" />
        </template>
        <template v-else>
          <div v-if="hasDesktop" class="preflight">
            <button type="button" :disabled="checking" @click="checkApps">
              <UiIcon name="check-square" :size="15"/>{{ checking ? "预检中…" : "执行前预检" }}
            </button>
            <p role="status">{{ appStatus || "仅在本机检查窗口和控件，不会填写或点击。" }}</p>
          </div>
          <section v-for="(step, index) in rule.steps" :key="index" class="preview-step">
            <div class="row">
              <strong>{{ index + 1 }}. {{ actions[step.kind] }}</strong>
              <span>{{ step.confirm ? '需确认' : '自动执行' }}</span>
            </div>
            <p v-if="isDesktop(step.kind)" class="target">{{ step.app }} · {{ step.target }}</p>
            <template v-if="checks[index]">
              <p class="result" :class="{ warning: !checks[index].ready }">
                <UiIcon :name="checks[index].ready ? 'check' : 'circle-alert'" :size="14"/>
                {{ checks[index].ready ? "已就绪" : "未就绪" }}<template v-if="checks[index].app"> · {{ checks[index].app }}</template>
              </p>
              <p v-if="checks[index].detail">{{ checks[index].detail }}</p>
              <AutomationChoices v-if="checks[index].choices.length" :items="checks[index].choices" @choose="selectApp(index, $event)"/>
            </template>
            <p v-if="step.kind==='createWorkitem'">项目 {{ step.projectId }} · 类型 {{ step.typeId }} · 指派给 {{ step.assignee }}</p>
            <p v-if="step.kind==='pipeline'">流水线 {{ step.pipelineId }} · {{ step.repo }} · {{ step.tag }}</p>
            <p v-if="step.kind==='finish'">触发时若云效状态为「{{ rule.requireStatus }}」，将完成待办。重复待办会生成下一期。</p>
            <p v-if="step.url">{{ step.url }} {{ step.field }}</p>
            <div class="sample" v-if="step.text">{{ sample(step.text) }}</div>
          </section>
        </template>
      </div>
      <button v-if="!review && rule.steps.length<8" type="button" class="add" @click="add"><UiIcon name="plus" :size="15"/> 添加下一步</button>
      <template v-if="review">
        <p v-if="hasDesktop">请保持应用打开。应用步骤需逐次确认。<template v-if="rule.steps.some(s=>s.kind==='appClick')">点击可能发送或提交内容。</template><template v-if="rule.steps.some(s=>s.kind==='appFill')">填入会覆盖原值。</template></p>
        <p>已启用的操作在应用运行期间生效。手动执行或错过触发时间时需要确认。</p>
        <p v-if="rule.steps.some(step => /\{\{(云效|上一步)\./.test(step.text))">云效和上一步的变量将在执行时替换。</p>
      </template>
    </div>
    <p role="alert" v-if="reason || profileIssue" class="panel-error">{{ reason || profileIssue }}</p>
    <footer>
      <button type="button" :disabled="saving || checking" @click="review ? mode(false) : emit('cancel')">{{ review ? "返回修改" : "取消" }}</button>
      <button v-if="review" type="button" class="primary" :disabled="saving || checking || !!reason" @click="!($event.detail > 1) && confirm()">
        {{ !rule.taskId ? "保存模板" : rule.enabled ? "保存并启用" : "保存为停用" }}
      </button>
      <button v-else type="submit" class="primary" :disabled="saving || !!reason || reading">预览操作</button>
    </footer>
  </form>
</template>

<style scoped>
.editor { display: flex; flex-direction: column; min-height: 0; gap: 7px; }
.trigger, .offset, .row { display: flex; align-items: center; gap: 7px; justify-content: space-between; }
.trigger .select-trigger { flex: .8; }
.offset { justify-content: flex-end; }
.offset input { width: 93px; }
.row span { color: var(--brand-ink); font-size: 12px; flex: none; }
.jump { padding: 4px; color: var(--brand-ink); font-size: 12px; }
.subject { color: var(--brand-ink); }
.target { font-weight: 600; }
.steps { display: grid; gap: 9px; grid-template-columns: minmax(0, 1fr); }
.sample { white-space: pre-wrap; user-select: text; }
.preflight { display: flex; gap: 8px; align-items: center; }
.preflight button { flex: none; padding: 7px 9px; background: var(--brand-soft); }
.preflight button, .preview-step .result { display: flex; align-items: center; gap: 4px; color: var(--brand-ink); }
.preview .warning, .preview-step .warning { color: var(--warning); }
.preview { background: var(--brand-soft); }
.editor .preview, .editor .preview-step { gap: 4px; padding: 8px 10px; }
@media (max-height: 380px) {
  .editor .preview, .editor .preview-step { gap: 2px; padding: 5px 8px; margin-top: 4px; }
}
.add { flex: none; color: var(--brand-ink); }
</style>
