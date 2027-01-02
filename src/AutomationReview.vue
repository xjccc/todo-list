<script setup lang="ts">
import { needsProvider, useAutomationAiHint } from "./useAutomationAi";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { acceptsPrevious, actions, automation, canQueueBackground, canRunYunxiaoTogether, mayFillGoal, isDesktop, isDesktopState, isFeishuEdit, missingConnections, mustConfirm, needsConnection,
  browserInputIssue, browserResultInputs, needsDesktopPermission, textLabel, triggerLabel, yunxiaoEditFieldLabel, yunxiaoEditIssue,
  type DesktopCheck, type Profile, type Rule, type Step } from "./automation";
import { browserActionLabel, browserStepIssue } from "./browserTask";
import { desktopStep } from "./desktopSteps";
import { pluginIssue, type Plugins } from "./automationPlugins";
import { feishuEditIssue, pagePreview, sessionIssue, sessionOptions } from "./sessionSteps";
import type { Task } from "./tasks";
import { useActivationGuard } from "./useActivationGuard";
import AutomationChoices from "./AutomationChoices.vue";
import AutomationPermission from "./AutomationPermission.vue";
import UiIcon from "./UiIcon.vue";

const AutomationMaterials = defineAsyncComponent(() => import("./AutomationMaterials.vue"));
const AutomationSession = defineAsyncComponent(() => import("./AutomationSession.vue"));
const aiHint = useAutomationAiHint();
const props = defineProps<{ plugins?: Plugins; task?: Task; reason: string; saving: boolean; templateMode: boolean }>();
const rule = defineModel<Rule>({ required: true });
const emit = defineEmits<{ share: [rule: Rule]; modify: []; save: [revision: string | null, runNow?: boolean] }>();
const queueBackground = computed(() => canQueueBackground(rule.value));
const browserInputs = computed(() => browserResultInputs(rule.value.steps));
const runTogether = computed(() => canRunYunxiaoTogether(rule.value));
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
  isFeishuEdit(step.kind) || ["browser", "wecom", "webhook", "ai", "session", "feishuTable", "feishuDocument", "yunxiaoEdit", "createWorkitem", "pipeline"].includes(step.kind)));
// Keep the fields mounted after the first keystroke. A change here only
// edits the draft and goes through the same validation as the full editor.
const directEdit = rule.value.steps.length === 1 && isFeishuEdit(rule.value.steps[0].kind);
const editFields = rule.value.steps.map(step => isFeishuEdit(step.kind) && !!feishuEditIssue(step));
const report = rule.value.steps.length === 2 && rule.value.steps[0].kind === "session"
  && rule.value.steps[1].kind === "feishuTable" ? rule.value.steps[1] : undefined;
const needsLink = report && !report.url;
const needsHeading = report && !report.app;
const tableTargets = computed(() => rule.value.steps.map((step, index) => {
  if (step.kind !== "feishuTable") return "";
  const date = rule.value.steps[index - 1]?.target || props.task?.dueDate;
  return pagePreview(step.target, date) + " · " + (step.app || "页面中唯一的表格");
}));
let version = 0;
let closed = false;

// AI suggestions may omit fields that the manual form normally requires.
function missingField(step: Step, index: number) {
  const kind = step.kind;
  const blocked = browserInputIssue(step, browserInputs.value[index]);
  if (blocked) return blocked;
  if (kind === "yunxiaoEdit") return yunxiaoEditIssue(step);
  const previous = rule.value.steps[index - 1]?.kind;
  if (kind === "browser") return browserStepIssue(step, previous);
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
  if (step.text.includes("{{上一步.结果}}") && !acceptsPrevious(kind, previous, step.app)) {
    return index === 0 ? "第一步没有上一步结果" : "读取的控件内容仅可用于填写或条件判断，或单独确认后发送给新会话";
  }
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
    if (!rule.value.enabled || isFeishuEdit(step.kind) || ["browser", "ai", "session", "feishuTable", "feishuDocument", "yunxiaoEdit"].includes(step.kind))
      return { label: "执行时检查" };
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
function save(event: MouseEvent, runNow = false) {
  if (blocked.value || event.detail > 1 || (runNow && !runTogether.value && !queueBackground.value)) return;
  guard();
  if (runNow) emit("save", profile.value?.revision ?? null, true);
  else emit("save", profile.value?.revision ?? null);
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
        <p>{{ templateMode ? "仅存为模板" : rule.taskId ? task?.title || "原待办已移除" : "待选择绑定待办" }} · {{ triggerLabel(rule, task) }}{{ rule.taskId && !rule.enabled ? " · 已停用" : "" }}</p>
        <p v-for="(target, index) in tableTargets.filter(Boolean)" :key="index" class="target">飞书 · {{ target }}</p>
        <p v-if="rule.backgroundOnly">仅后台 · 逐步确认，不切窗。失败或结果不明时请查看执行记录。</p>
        <p v-else class="warning">已关闭仅后台操作。前台步骤经授权后可能切换窗口或占用输入。</p>
        <p v-if="rule.backgroundOnly && rule.steps.some(step => step.via==='chrome')" class="warning">请先打开目标页面，再切到其他标签。目标标签可见时会停止，请勿在执行中切回。</p>
        <template v-if="report && !templateMode">
          <label v-if="needsLink">飞书链接
            <input type="url" v-model.trim="report.url" maxlength="4096" placeholder="粘贴飞书页面的纯链接">
          </label>
          <label v-if="needsHeading">文档内标题或工作表名（可选）
            <input v-model.trim="report.app" maxlength="80" placeholder="留空时只匹配唯一表格">
          </label>
        </template>
        <p v-if="aiHint && rule.steps.some(needsProvider)" class="ai-setup">{{ aiHint }}</p>
        <p v-if="directEdit" class="warning">执行时核对原表，确认后才写入飞书。</p>
        <p v-else-if="outgoing.length" class="warning">以下步骤会向外部服务发送数据，请核对目标和内容。{{ outgoing.map(step => actions[step.kind]).join("、") }}</p>
        <p v-if="rule.workitemId">工作项 {{ rule.workitemId }}{{ rule.requireStatus ? " · 仅 " + rule.requireStatus : "" }}</p>
        <p v-if="profile?.organizationId && (rule.workitemId || rule.steps.some(s => s.kind==='pipeline' || s.kind==='createWorkitem'))">云效组织 {{ profile.organizationId }}</p>
        <p v-if="profile && rule.steps.some(s=>s.kind==='wecom')">企微机器人{{ profile.hasWecom ? '已配置' : '未配置' }}</p>
        <p v-if="profile && rule.steps.some(s=>s.kind==='webhook')">Webhook {{ profile.hasWebhook ? '已配置' : '未配置' }}</p>
      </section>
      <section v-for="(step, index) in rule.steps" :key="index" class="preview-step">
        <div class="row">
          <strong>{{ index + 1 }}. {{ actions[step.kind] }}</strong>
          <span>{{ runTogether ? '可合并授权' : (step.confirm || mustConfirm(step.kind)) ? '需确认' : '自动执行' }}</span>
        </div>
        <template v-if="step.kind==='browser'">
          <p v-if="step.field==='readBatch'" class="target">同站连续读取 · {{ step.text.split("\n").length + 1 }} 页，仅限以下地址</p>
          <p v-else class="target">{{ browserActionLabel(step.field) }} · {{ step.target || (step.field==="read" ? "标题和正文" : "唯一搜索框") }}</p>
          <p>使用已配对 Chrome 的登录态，请核对账号。首次访问请在超时前点扩展授权，离线时不会切到前台。</p>
          <p v-if="step.field==='fill' || step.field==='click'" class="warning">目标网站可能立即保存改动。为保护已有草稿，同站其他页面打开时会停止写入。请核对账号、网址和内容。</p>
          <p v-if="step.text.includes('{{上一步.结果}}')" class="warning">这一步会将{{ browserInputs[index] ? "来自网页的内容" : "上一步结果" }}提供给目标网站。请在执行时核对原文。</p>
        </template>
        <p v-if="browserInputs[index] && (step.kind==='ai' || (step.kind==='session' && step.app==='provider'))" class="warning">
          这一步会向模型发送{{ rule.steps[index-1]?.kind==='browser' ? "网页结果" : "由网页内容生成的结果" }}。执行时请先核对原文。
        </p>
        <p v-if="browserInputs[index] && step.kind==='draft'" class="warning">草稿包含来自网页的内容。请在复制或发送前核对。</p>
        <template v-if="isDesktop(step.kind)">
          <p v-if="step.app" class="target">{{ step.app }}{{ step.target ? " · " + step.target : "" }}</p>
          <p v-if="desktopStep(step.kind)?.foreground" class="warning">前台操作，可能切换窗口或移动指针。</p>
          <p v-if="rule.backgroundOnly && step.kind==='appFill'">后台写入前核对目标窗口和控件。只填写已核实的空框，应用可能自动保存。</p>
          <p v-else-if="desktopStep(step.kind)?.note">{{ desktopStep(step.kind)?.note }}</p>
        </template>
        <p v-if="step.kind==='openUrl'" class="warning">确认后会在 Chrome 中打开网页，可能切到前台。</p>
        <p v-if="step.kind==='createWorkitem'">项目 {{ step.projectId }} · 类型 {{ step.typeId }} · 指派给 {{ step.assignee }}</p>
        <p v-if="step.kind==='pipeline'">流水线 {{ step.pipelineId }} · {{ step.repo }} · {{ step.tag }}</p>
        <p v-if="step.kind==='finish'">触发时若云效状态为「{{ rule.requireStatus }}」，将完成待办。重复待办会生成下一期。</p>
        <template v-if="step.kind==='session'">
          <p class="target">{{ sessionOptions.find(option => option.value === step.app)?.label }}<template v-if="step.source || step.field || step.target"> · {{ step.target || task?.dueDate || "执行日" }} 所在周</template></p>
          <AutomationMaterials v-if="plugins?.session" :model-value="step" :task-id="rule.taskId" readonly/>
          <p v-if="rule.steps[index-1]?.kind==='appRead' && step.text.includes('{{上一步.结果}}')" class="warning">会发送上一步读取的控件原文。请在执行时单独核对。</p>
          <p>确认后发送给模型，可能产生费用。{{ rule.steps[index+1]?.kind==='feishuTable' ? "会话将按下一步的列名和分区整理内容。" : "" }}</p>
        </template>
        <template v-if="isFeishuEdit(step.kind)">
          <AutomationSession v-if="editFields[index] && plugins?.feishu" :model-value="step" :task-id="rule.taskId"/>
          <template v-else>
            <template v-if="step.kind==='feishuAddRow'">
              <p class="sample" v-for="(column, i) in step.field.split('|')" :key="i">{{ column }} → {{ step.text.split('|')[i] }}</p>
              <p>在末尾空行新增，按「{{ step.field.split('|')[0] }}」查重。</p>
            </template>
            <template v-else>
              <p>查找内容「{{ step.target }}」 · 完整匹配</p>
              <p class="sample">「{{ step.field }}」{{ step.kind === 'feishuSetCell' ? "改为" : "末尾追加" }}「{{ step.text }}」</p>
            </template>
            <p class="target">{{ step.via === 'chrome' ? "Google Chrome（Mac）" : "飞书 CLI" }} · {{ step.app || "链接中的唯一表格" }}</p>
            <p>{{ step.url }}</p>
          </template>
        </template>
        <template v-else-if="step.kind==='feishuTable'">
          <p class="target">{{ tableTargets[index] }}</p>
          <p>{{ step.url }}</p>
          <p>列名 · {{ step.field.split("\n")[0].replaceAll("|", "、") }}</p>
          <p>分区 · {{ step.field.split("\n")[1]?.replaceAll("|", "、") }}</p>
          <template v-if="step.via==='chrome'">
            <p v-if="step.text">固定内容填表 · 通过 Mac 上已登录的 Chrome 写入以下内容。无需 AI，不读取其他待办。</p>
            <p v-else-if="rule.backgroundOnly">模型只整理内容。若无法定位原生表格，将停止执行。</p>
            <p v-else>待办清单直接控制 Mac 上已登录的 Chrome，模型只整理内容。无法定位单元格时可在执行记录核对原表、分区复制。</p>
            <p v-if="!rule.backgroundOnly" class="warning">若需按分区粘贴到网格，须启用「桌面操作」。单独确认后会激活 Chrome，无需系统剪贴板。</p>
          </template>
          <p v-else>用飞书 CLI 读取目标表格。</p>
          <p>核对差异并单独确认后，只写空白行。</p>
        </template>
        <template v-else-if="step.kind==='feishuDocument'">
          <p class="target">{{ step.app ? '追加至「' + step.app + '」章节末尾' : '追加至链接所指文档末尾' }}</p>
          <p>{{ step.url }}</p>
          <p v-if="step.via==='chrome'">使用 Mac 上已登录飞书的 Chrome，在已打开的标签页中后台核对。无法定位时保留正文供复制。</p>
          <p v-else>使用飞书 CLI（lark-cli）追加正文。</p>
          <p>写入前单独确认，不覆盖已有内容。</p>
        </template>
        <template v-else-if="step.kind==='yunxiaoEdit'">
          <p class="target">Chrome · {{ yunxiaoEditFieldLabel(step.field) }}</p>
          <p>请先打开工作项，后台只使用匹配的标签页。</p>
          <p>{{ step.url }}</p>
          <p v-if="step.field==='effort'">工时登记日 · {{ step.target }}</p>
          <p v-if="step.field==='comment'" class="warning">评论将公开发布，可能通知相关人员。</p>
          <p v-if="mayFillGoal(step)">若原描述首行只有「目标：」，则补全该行。否则追加到末尾。</p>
          <p v-else-if="step.field==='description'">追加到现有描述末尾，保留原文。</p>
          <div class="sample">{{ step.text }}{{ step.field==='effort' ? ' 分钟' : '' }}</div>
          <p v-if="!runTogether">手动执行后，请在执行记录中单独确认本次写入。</p>
        </template>
        <p v-else-if="step.url">{{ step.url }} {{ step.kind==='browser' ? '' : step.field }}</p>
        <div class="sample" v-if="!isFeishuEdit(step.kind) && step.kind!=='yunxiaoEdit' && step.text"><span v-if="desktopStep(step.kind)?.parameter && step.kind!=='appFill'">{{ textLabel(step.kind) }} · </span>{{ step.kind==='feishuTable' || step.field==='readBatch' ? step.text : sample(step.text) }}</div>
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
          <div class="targets">
            <button v-for="name in checks[index]?.targets" :key="name" type="button" :disabled="locked || saving"
              @click="selectTarget(index, name, $event)">{{ name }}</button>
          </div>
        </template>
      </section>
      <template v-if="hasDesktop">
        <AutomationPermission v-if="rule.steps.some(needsDesktopPermission)" @recheck="checkApps"/>
        <p v-if="rule.backgroundOnly">预检只检查本机目标。无法核对时会停止，不会改用前台输入。</p>
        <p v-else>预检只在本机检查目标，不执行操作。可连续执行的步骤会列在同一张确认卡上，敏感步骤另行确认。</p>
        <p v-if="rule.steps.some(s=>isDesktopState(s.kind))">控件已处于目标状态时不会重复操作，无法核实时停止。</p>
      </template>
      <p v-if="!runTogether && !rule.backgroundOnly">应用运行期间在后台处理。需要授权时，请在「执行记录」确认。</p>
      <p v-if="rule.steps.some(step => /\{\{(云效|上一步)\./.test(step.text))">云效和上一步的变量将在执行时替换。</p>
    </div>
    <p v-if="issue" role="alert" class="panel-error">{{ issue }}</p>
    <p v-if="runTogether" id="yunxiao-save-note" class="warning">请先在 Chrome 打开工作项。「保存并执行本次」将按顺序写入以上 {{ rule.steps.length }} 项，不再逐步确认。仅保存请选「保存并启用」。</p>
    <footer>
      <button v-if="templateMode" type="button" :disabled="locked || saving || checking || reading"
        @click="$event.detail <= 1 && emit('share', rule)">复制模板</button>
      <button type="button" :class="{ primary: !runTogether && !queueBackground }" :disabled="blocked" @click="save">
        {{ templateMode ? "保存模板" : rule.enabled ? "保存并启用" : "保存为停用" }}
      </button>
      <button v-if="queueBackground" type="button" class="primary" :disabled="blocked" @click="save($event, true)">保存并排队</button>
      <button v-if="runTogether" type="button" class="primary" :disabled="blocked" aria-describedby="yunxiao-save-note"
        @click="save($event, true)">保存并执行本次</button>
    </footer>
  </div>
</template>

<style scoped>
.review { display: flex; flex-direction: column; min-height: 0; gap: 7px; }
.panel-error { flex: none; padding-block: 5px; }
.row { display: flex; align-items: center; gap: 7px; justify-content: space-between; }
.row span, .tools button, .preview-step .result { font-size: 12px; }
.row span { flex: none; color: var(--muted); }
.tools button, .preview-step .result { color: var(--brand-ink); }
.tools button, .result { display: flex; align-items: center; gap: 4px; }
.tools button { padding: 5px 6px; }
.preview-step .target { font-weight: 600; color: var(--text); }
.sample { white-space: pre-wrap; user-select: text; }
.targets { display: flex; flex-wrap: wrap; gap: 4px; }
.targets button { max-width: 100%; overflow-wrap: anywhere; font-size: 12px; color: var(--brand-ink); }
.review .warning { color: var(--warning); }
.review .preview { background: var(--subtle); border-radius: var(--radius-group); border: 0; padding: 8px; gap: 3px; }
.review .preview-step { gap: 3px; padding: 7px 2px; }
@media (max-height: 380px) {
  .review .preview, .review .preview-step { gap: 2px; padding-block: 5px; margin-top: 4px; }
}
</style>
