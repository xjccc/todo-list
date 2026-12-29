<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { acceptsPrevious, actions, automation, isDesktop, isDesktopState, missingConnections, needsConnection,
  needsDesktopPermission, textLabel, triggerLabel,
  type DesktopCheck, type Profile, type Rule, type Step } from "./automation";
import { desktopStep } from "./desktopSteps";
import { pluginIssue, type Plugins } from "./automationPlugins";
import { pagePreview, sessionIssue, sessionOptions } from "./sessionSteps";
import type { Task } from "./tasks";
import { useActivationGuard } from "./useActivationGuard";
import AutomationChoices from "./AutomationChoices.vue";
import AutomationPermission from "./AutomationPermission.vue";
import UiIcon from "./UiIcon.vue";

const AutomationMaterials = defineAsyncComponent(() => import("./AutomationMaterials.vue"));
const props = defineProps<{ plugins?: Plugins; task?: Task; reason: string; saving: boolean }>();
const rule = defineModel<Rule>({ required: true });
const emit = defineEmits<{ share: [rule: Rule]; modify: []; save: [revision: string | null] }>();
const { locked, guard } = useActivationGuard();
const scroller = ref<HTMLElement>();
const profile = shallowRef<Profile>();
const profileIssue = ref("");
const reading = ref(false);
const checking = ref(false);
const failure = ref("");
const checks = shallowRef<(DesktopCheck | undefined)[]>([]);
const hasDesktop = computed(() => props.plugins?.desktop && rule.value.steps.some(step => isDesktop(step.kind)));
const outgoing = computed(() => rule.value.steps.filter(step =>
  ["wecom", "webhook", "ai", "session", "feishuTable", "createWorkitem", "pipeline"].includes(step.kind)));
const tableTargets = computed(() => rule.value.steps.map((step, index) => {
  if (step.kind !== "feishuTable") return "";
  const date = rule.value.steps[index - 1]?.target || props.task?.dueDate;
  return pagePreview(step.target, date) + " · " + step.app;
}));
let version = 0;
let closed = false;

// AI suggestions may omit fields that the manual form normally requires.
function missingField(step: Step, index: number) {
  const kind = step.kind;
  const previous = rule.value.steps[index - 1]?.kind;
  const handoff = sessionIssue(step, previous);
  if (handoff) return handoff;
  const spec = desktopStep(kind);
  if (spec) {
    if (!step.confirm) return "桌面步骤需要执行前确认";
    if (spec.target !== "system" && !step.app.trim()) return "请填写应用";
    if (spec.target === "control" && !step.target.trim()) return "请填写控件";
    if (spec.target === "notification" && !step.target.trim()) return "请填写通知标题";
    if (!spec.parameter?.variables && step.text.includes("{{")) return "该参数不能使用变量";
  }
  if (step.text.includes("{{上一步.结果}}") && !acceptsPrevious(kind, previous))
    return index === 0 ? "第一步没有上一步结果" : "读取的控件内容仅可用于填写或条件判断，或单独确认后发送给新会话";
  if ((kind === "openUrl" || kind === "fill") && !step.url.trim()) return "请填写网址";
  if (kind === "fill" && !step.field.trim()) return "请填写表单字段";
  if (kind === "createWorkitem" && !(step.projectId && step.typeId && step.assignee)) return "请填写项目、类型和负责人";
  if (kind === "pipeline" && !(step.pipelineId && step.repo && step.tag)) return "请填写流水线、代码库和标签";
  if (textLabel(kind) && !step.text.trim()) return "请填写" + textLabel(kind);
  return "";
}
const incomplete = computed(() => rule.value.steps.map(missingField));
const issue = computed(() => {
  if (props.reason || profileIssue.value) return props.reason || profileIssue.value;
  const index = incomplete.value.findIndex(Boolean);
  if (index >= 0) return `第 ${index + 1} 步 · ${incomplete.value[index]}`;
  const missing = profile.value ? missingConnections(rule.value, profile.value) : [];
  return missing.length ? "请配置" + missing.join("、") + "。在「连接」中保存后，请重新预览。" : "";
});

async function checkApps() {
  if (closed || props.saving || !hasDesktop.value) return;
  // Permission changes supersede the in-flight probe. Only run the latest request next.
  const current = ++version;
  checks.value = [];
  failure.value = "";
  if (checking.value) return;
  checking.value = true;
  try {
    const plan = rule.value.steps.map((step, i) => incomplete.value[i] ? undefined : step);
    const results = await automation.desktopPreflight(plan);
    if (current === version) checks.value = results;
  } catch (error) {
    if (current === version) failure.value = String(error) || "预检失败，请重新预检。";
  } finally {
    checking.value = false;
    if (!closed && current !== version) void checkApps();
    else if (!closed) guard();
  }
}
function selectApp(index: number, identifier: string) {
  if (props.saving || !checks.value[index]?.choices.some(option => option.identifier === identifier)) return;
  rule.value.steps[index].app = identifier;
  void checkApps();
}
function selectTarget(index: number, target: string, event: MouseEvent) {
  if (event.detail > 1 || locked.value || checking.value || props.saving || !checks.value[index]?.targets?.includes(target)) return;
  rule.value.steps[index].target = target;
  void checkApps();
}
onMounted(async () => {
  scroller.value?.focus({ preventScroll: true });
  guard();
  void checkApps();
  if (!rule.value.enabled || !needsConnection(rule.value)) return;
  reading.value = true;
  try { profile.value = await automation.profile(); }
  catch (error) { profileIssue.value = String(error) || "读取连接失败，请返回修改后重试。"; }
  finally {
    reading.value = false;
    if (!closed) guard();
  }
});
watch(() => props.saving, saving => { if (!saving) guard(); });
onBeforeUnmount(() => { closed = true; version++; });

function stepResult(step: Step, index: number) {
  const missing = incomplete.value[index];
  if (missing) return { label: "待补全", detail: missing, warning: true };
  const inactive = pluginIssue(props.plugins, [step]);
  if (inactive) return { label: "未启用", detail: inactive, warning: true };
  if (!isDesktop(step.kind)) {
    if (!rule.value.enabled || step.kind === "ai" || step.kind === "session" || step.kind === "feishuTable") return { label: "执行时检查" };
    const plan = { steps: [step], workitemId: step.kind === "finish" ? rule.value.workitemId : "" };
    if (needsConnection(plan)) {
      if (reading.value) return { label: "预检中…" };
      if (!profile.value || missingConnections(plan, profile.value).length)
        return { label: "未就绪", detail: "请核对连接", warning: true };
    }
    return { label: "配置已填写" };
  }
  if (checking.value) return { label: "预检中…" };
  const check = checks.value[index];
  if (!check) return { label: "未就绪", detail: failure.value || "预检结果不完整，请重新预检。", warning: true };
  if (check.ready) return { label: "已就绪", detail: check.detail, ready: true };
  if (check.deferred) return { label: "执行时检查", detail: check.detail };
  return { label: "未就绪", detail: check.detail, warning: true };
}
const results = computed(() => rule.value.steps.map(stepResult));
const firstProblem = computed(() => results.value.findIndex(result => result.warning));
const blocked = computed(() => {
  if (props.saving || locked.value || reading.value || checking.value || issue.value) return true;
  // A scheduled task can target a window that will only be open at trigger time.
  if (!rule.value.enabled) return false;
  return !!failure.value || (rule.value.trigger === "manual" && firstProblem.value >= 0);
});
function save(event: MouseEvent) {
  if (blocked.value || event.detail > 1) return;
  guard();
  emit("save", profile.value?.revision ?? null);
}
function sample(value: string) {
  return value.replace(/\{\{待办\.(标题|截止时间)\}\}/g, (token, key: string) => {
    if (!props.task) return token;
    return key === "标题" ? props.task.title : [props.task.dueDate, props.task.dueTime].filter(Boolean).join(" ") || "无截止时间";
  });
}
</script>

<template>
  <div class="review">
    <div ref="scroller" class="panel-scroll" tabindex="-1" :inert="saving">
      <div class="row tools">
        <button type="button" @click="emit('modify')"><UiIcon name="chevron-left" :size="14"/>返回修改</button>
        <span v-if="!hasDesktop" role="status">已预览 · 未执行</span>
        <button v-if="hasDesktop" type="button" :disabled="checking" @click="!checking && checkApps()">
          <UiIcon name="refresh" :size="14"/>重新预检
        </button>
      </div>
      <section class="preview">
        <div class="row">
          <strong>{{ rule.name }}</strong>
          <span v-if="firstProblem >= 0" class="warning">第 {{ firstProblem + 1 }} 步{{ results[firstProblem].label }}</span>
          <span v-else>{{ rule.steps.length }} 步</span>
        </div>
        <p>{{ rule.taskId ? task?.title || "原待办已移除" : "仅存为模板" }} · {{ triggerLabel(rule, task) }}{{ rule.taskId && !rule.enabled ? " · 已停用" : "" }}</p>
        <p v-for="(target, index) in tableTargets.filter(Boolean)" :key="index" class="target">飞书 · {{ target }}</p>
        <p v-if="outgoing.length" class="warning">以下步骤会向外部服务发送数据，请核对目标和内容。{{ outgoing.map(step => actions[step.kind]).join("、") }}</p>
        <p v-if="rule.workitemId">工作项 {{ rule.workitemId }}{{ rule.requireStatus ? " · 仅 " + rule.requireStatus : "" }}</p>
        <p v-if="profile?.organizationId && (rule.workitemId || rule.steps.some(s => s.kind==='pipeline' || s.kind==='createWorkitem'))">云效组织 {{ profile.organizationId }}</p>
        <p v-if="profile && rule.steps.some(s=>s.kind==='wecom')">企微机器人{{ profile.hasWecom ? '已配置' : '未配置' }}</p>
        <p v-if="profile && rule.steps.some(s=>s.kind==='webhook')">Webhook {{ profile.hasWebhook ? '已配置' : '未配置' }}</p>
      </section>
      <section v-for="(step, index) in rule.steps" :key="index" class="preview-step">
        <div class="row">
          <strong>{{ index + 1 }}. {{ actions[step.kind] }}</strong>
          <span>{{ step.confirm ? '需确认' : '自动执行' }}</span>
        </div>
        <template v-if="isDesktop(step.kind)">
          <p v-if="step.app" class="target">{{ step.app }}{{ step.target ? " · " + step.target : "" }}</p>
          <p v-if="desktopStep(step.kind)?.foreground" class="warning">前台操作，可能切换窗口或移动指针。</p>
          <p v-if="desktopStep(step.kind)?.note">{{ desktopStep(step.kind)?.note }}</p>
        </template>
        <p v-if="step.kind==='createWorkitem'">项目 {{ step.projectId }} · 类型 {{ step.typeId }} · 指派给 {{ step.assignee }}</p>
        <p v-if="step.kind==='pipeline'">流水线 {{ step.pipelineId }} · {{ step.repo }} · {{ step.tag }}</p>
        <p v-if="step.kind==='finish'">触发时若云效状态为「{{ rule.requireStatus }}」，将完成待办。重复待办会生成下一期。</p>
        <template v-if="step.kind==='session'">
          <p class="target">{{ sessionOptions.find(option => option.value === step.app)?.label }} · {{ step.target || task?.dueDate || "执行日" }} 所在周</p>
          <AutomationMaterials v-if="plugins?.session" :model-value="step" :task-id="rule.taskId" readonly/>
          <p v-if="rule.steps[index-1]?.kind==='appRead' && step.text.includes('{{上一步.结果}}')" class="warning">会发送上一步读取的控件原文。请在执行时单独核对。</p>
          <p>确认后发送给模型，可能产生费用。{{ rule.steps[index+1]?.kind==='feishuTable' ? "会话将按下一步的列名和分区整理内容。" : "" }}</p>
        </template>
        <template v-if="step.kind==='feishuTable'">
          <p class="target">{{ tableTargets[index] }}</p>
          <p>{{ step.url }}</p>
          <p>列名 · {{ step.field.split("\n")[0].replaceAll("|", "、") }}</p>
          <p>分区 · {{ step.field.split("\n")[1]?.replaceAll("|", "、") }}</p>
          <template v-if="step.via==='chrome'">
            <p>待办清单直接控制 Mac 上已登录的 Chrome，模型只整理内容。无法定位单元格时可在执行记录核对原表、分区复制。</p>
            <p class="warning">若需按分区粘贴到网格，须启用「桌面操作」。单独确认后会激活 Chrome，无需系统剪贴板。</p>
          </template>
          <p v-else>用飞书 CLI 读取目标表格。</p>
          <p>核对差异并单独确认后，只写空白行。</p>
        </template>
        <p v-else-if="step.url">{{ step.url }} {{ step.field }}</p>
        <div class="sample" v-if="step.text"><span v-if="desktopStep(step.kind)?.parameter && step.kind!=='appFill'">{{ textLabel(step.kind) }} · </span>{{ sample(step.text) }}</div>
        <div role="status">
          <p class="result" :class="{ warning: results[index].warning }">
            <UiIcon :name="results[index].warning ? 'circle-alert' : results[index].ready ? 'check' : 'clock'" :size="14"/>
            {{ results[index].label }}<template v-if="checks[index]?.app && checks[index].app !== step.app"> · {{ checks[index].app }}</template>
          </p>
          <p v-if="results[index].detail">{{ results[index].detail }}</p>
        </div>
        <AutomationChoices v-if="checks[index]?.choices.length" :items="checks[index].choices" @choose="selectApp(index, $event)"/>
        <template v-if="desktopStep(step.kind)?.target==='control' && checks[index]?.targets?.length">
          <p>选择本机控件替换并重新预检。候选项不会发送给 AI。</p>
          <div class="targets" @pointerdown.capture="locked && guard()">
            <button v-for="name in checks[index]?.targets" :key="name" type="button" :disabled="locked || saving"
              @click="selectTarget(index, name, $event)">{{ name }}</button>
          </div>
        </template>
      </section>
      <template v-if="hasDesktop">
        <AutomationPermission v-if="rule.steps.some(needsDesktopPermission)" @recheck="checkApps"/>
        <p>预检只在本机检查目标，不执行操作。可连续执行的步骤会列在同一张确认卡上，敏感步骤另行确认。</p>
        <p v-if="rule.steps.some(s=>isDesktopState(s.kind))">控件已处于目标状态时不会重复操作，无法核实时停止。</p>
      </template>
      <p>已启用的操作在应用运行期间生效。手动执行或错过触发时间时需要确认。</p>
      <p v-if="rule.steps.some(step => /\{\{(云效|上一步)\./.test(step.text))">云效和上一步的变量将在执行时替换。</p>
    </div>
    <p v-if="issue" role="alert" class="panel-error">{{ issue }}</p>
    <footer @pointerdown.capture="locked && guard()">
      <button v-if="!rule.taskId" type="button" :disabled="locked || saving || checking || reading"
        @click="$event.detail <= 1 && emit('share', rule)">复制模板</button>
      <button type="button" class="primary" :disabled="blocked" @click="save">
        {{ !rule.taskId ? "保存模板" : rule.enabled ? "保存并启用" : "保存为停用" }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.review { display: flex; flex-direction: column; min-height: 0; gap: 7px; }
.panel-error { flex: none; padding-block: 5px; }
.row { display: flex; align-items: center; gap: 7px; justify-content: space-between; }
.row span, .tools button, .preview-step .result { color: var(--brand-ink); font-size: 12px; }
.row span { flex: none; }
.tools button, .result { display: flex; align-items: center; gap: 4px; }
.tools button { padding: 5px 6px; }
.preview-step .target { font-weight: 600; color: var(--text); }
.sample { white-space: pre-wrap; user-select: text; }
.targets { display: flex; flex-wrap: wrap; gap: 4px; }
.targets button { max-width: 100%; overflow-wrap: anywhere; font-size: 12px; color: var(--brand-ink); }
.preview .warning, .preview-step .warning { color: var(--warning); }
.review .preview { background: var(--brand-soft); }
.review .preview, .review .preview-step { gap: 3px; padding: 7px 10px; }
@media (max-height: 380px) {
  .review .preview, .review .preview-step { gap: 2px; padding: 5px 8px; margin-top: 4px; }
}
</style>
