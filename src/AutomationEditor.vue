<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, toRaw, watch } from "vue";
import { actions, automation, makeStep, missingConnections, needsConnection, triggerLabel, triggers, type Profile, type Rule } from "./automation";
import { desktop } from "./desktop";
import type { AiConfig } from "./assistant";
import { type Task } from "./tasks";
import AutomationLink from "./AutomationLink.vue";
import AutomationStep from "./AutomationStep.vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const props = defineProps<{ initial: Rule; tasks: Task[]; saving: boolean; canBind: boolean }>();
const emit = defineEmits<{
  save: [rule: Rule, expectedRevision: string | null, expectedTask: Task | null];
  cancel: [];
  dirty: [];
  modify: [];
}>();
const rule = ref<Rule>(structuredClone(props.initial));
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
const proposing = ref(false);
const proposalError = ref("");
const ai = ref<AiConfig>();
async function readAi(event: Event) {
  if (!(event.target instanceof HTMLDetailsElement) || !event.target.open) return;
  proposalError.value = "";
  ai.value = undefined;
  try {
    const settings = await desktop.aiSettings();
    if (settings.config.enabled && settings.credentialSaved) ai.value = settings.config;
    else proposalError.value = "请先在应用设置启用 AI 服务商并保存密钥。";
  } catch { proposalError.value = "暂时无法读取 AI 设置。"; }
}
async function propose() {
  if (!ai.value || !prompt.value.trim() || proposing.value) return;
  proposing.value = true;
  proposalError.value = "";
  try {
    const draft = await automation.propose(prompt.value.trim(), toRaw(ai.value));
    rule.value = { ...rule.value, ...draft };
    direction.value = Math.sign(draft.offsetMinutes);
    minutes.value = Math.abs(draft.offsetMinutes) || 30;
    prompt.value = "";
    proposalError.value = "已填入建议，请核对所有步骤并补全参数。";
  } catch (reason) { proposalError.value = String(reason); }
  finally { proposing.value = false; }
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
  rule.value.steps.push(makeStep("draft"));
  nextTick(() => scroller.value?.scrollTo(0, scroller.value.scrollHeight));
}
async function submit() {
  if (reason.value || props.saving || proposing.value || review.value || reading.value) return;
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
  if (reason.value || props.saving || !review.value) return;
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
  <form class="editor" @submit.prevent="submit">
    <div ref="scroller" class="panel-scroll" :inert="proposing || reading || saving">
      <template v-if="!review">
        <div class="row">
          <details @toggle="readAi">
            <summary><UiIcon name="sparkles" :size="15"/> 用 AI 起草操作</summary>
            <textarea v-model="prompt" rows="2" aria-label="描述自动化需求" maxlength="2000" placeholder="提前 30 分钟准备一条微信催办消息"/>
            <p v-if="ai">仅发送上面的描述给 {{ ai.profileName }} · {{ ai.model }}，可能产生费用。建议会替换名称、触发方式和步骤，待你核对保存。</p>
            <p v-if="proposalError" role="status">{{ proposalError }}</p>
            <button class="wide" type="button" :disabled="!ai || !prompt.trim() || proposing" @click="propose">{{ proposing ? "正在生成…" : "确认发送并起草" }}</button>
          </details>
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
          <AutomationStep v-for="(_, index) in rule.steps" :key="index" v-model="rule.steps[index]"
            :index="index" :count="rule.steps.length" :linked="!!rule.workitemId || rule.steps.slice(0, index).some(s => s.kind === 'createWorkitem')" @move="move(index, $event)"
            @remove="rule.steps.splice(index, 1)" />
        </div>
        <button v-if="rule.steps.length<8" type="button" class="add" @click="add"><UiIcon name="plus" :size="15"/> 添加下一步</button>
      </template>
      <template v-else>
        <section class="preview">
          <strong>{{ rule.name }}</strong>
          <p>{{ rule.taskId ? task?.title || "原待办已移除" : "仅存为模板" }}</p>
          <p>{{ schedule }}{{ rule.taskId && !rule.enabled ? " · 已停用" : "" }}</p>
          <p v-if="outgoing.length" class="warning">以下步骤会向外部服务发送数据，请核对目标和内容。{{ outgoing.map(step => actions[step.kind]).join("、") }}</p>
          <p v-if="rule.workitemId">工作项 {{ rule.workitemId }}{{ rule.requireStatus ? " · 仅 " + rule.requireStatus : "" }}</p>
          <p v-if="profile?.organizationId && (rule.workitemId || rule.steps.some(s => s.kind==='pipeline' || s.kind==='createWorkitem'))">云效组织 {{ profile.organizationId }}</p>
          <p v-if="profile && rule.steps.some(s=>s.kind==='wecom')">企微机器人{{ profile.hasWecom ? '已配置' : '未配置' }}</p>
          <p v-if="profile && rule.steps.some(s=>s.kind==='webhook')">Webhook {{ profile.hasWebhook ? '已配置' : '未配置' }}</p>
        </section>
        <section v-for="(step, index) in rule.steps" :key="index">
          <div class="row">
            <strong>{{ index + 1 }}. {{ actions[step.kind] }}</strong>
            <span>{{ step.confirm ? '需确认' : '自动执行' }}</span>
          </div>
          <p v-if="step.kind==='createWorkitem'">项目 {{ step.projectId }} · 类型 {{ step.typeId }} · 指派给 {{ step.assignee }}</p>
          <p v-if="step.kind==='pipeline'">流水线 {{ step.pipelineId }} · {{ step.repo }} · {{ step.tag }}</p>
          <p v-if="step.kind==='finish'">触发时若云效状态为「{{ rule.requireStatus }}」，将完成待办。重复待办会生成下一期。</p>
          <p v-if="step.url">{{ step.url }} {{ step.field }}</p>
          <div class="sample" v-if="step.text">{{ sample(step.text) }}</div>
        </section>
        <p>云效和上一步的变量将在执行时替换。已启用的操作在应用运行期间生效。手动执行或错过触发时间时需要确认。</p>
      </template>
    </div>
    <p role="alert" v-if="reason || profileIssue" class="panel-error">{{ reason || profileIssue }}</p>
    <footer>
      <button type="button" :disabled="saving" @click="review ? mode(false) : emit('cancel')">{{ review ? "返回修改" : "取消" }}</button>
      <button v-if="review" type="button" class="primary" :disabled="saving || !!reason" @click="!($event.detail > 1) && confirm()">
        {{ !rule.taskId ? "保存模板" : rule.enabled ? "保存并启用" : "保存为停用" }}
      </button>
      <button v-else type="submit" class="primary" :disabled="saving || !!reason || proposing || reading">预览操作</button>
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
details[open] + .jump { display: none; }
.steps { display: grid; gap: 9px; grid-template-columns: minmax(0, 1fr); }
.sample { white-space: pre-wrap; user-select: text; }
.preview .warning { color: var(--warning); }
.preview { background: var(--brand-soft); }
.add { flex: none; color: var(--brand-ink); }
</style>
