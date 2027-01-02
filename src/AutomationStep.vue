<script setup lang="ts">
import { needsProvider, useAutomationAiHint } from "./useAutomationAi";
import { computed, defineAsyncComponent } from "vue";
import { acceptsPrevious, actions, isDesktopState, isFeishuEdit, makeStep, mustConfirm, supportsBackground, textLabel, yunxiaoEditFields,
  yunxiaoEditFieldLabel, type ActionKind, type Step } from "./automation";
import { desktopStep } from "./desktopSteps";
import { pluginFor, type Plugins } from "./automationPlugins";
import AutomationBrowser from "./AutomationBrowser.vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const AutomationSession = defineAsyncComponent(() => import("./AutomationSession.vue"));
const AutomationDesktop = defineAsyncComponent(() => import("./AutomationDesktop.vue"));
const aiHint = useAutomationAiHint();
const props = defineProps<{ plugins?: Plugins; backgroundOnly?: boolean; templateMode: boolean; taskId: string; defaultService: string; index: number; count: number; previous?: ActionKind; linked: boolean; permissionRevision: number }>();
const step = defineModel<Step>({ required: true });
const emit = defineEmits<{ remove: []; move: [by: number] }>();
const inactive = computed(() => {
  const key = pluginFor(step.value.kind);
  return key && !props.plugins?.[key];
});
const spec = computed(() => desktopStep(step.value.kind));
const parameter = computed(() => spec.value?.parameter);
const options = computed(() => (Object.keys(actions) as ActionKind[]).filter(kind =>
  step.value.kind === kind || (props.backgroundOnly ? supportsBackground(kind) : kind !== "browser")).filter(kind =>
  !isFeishuEdit(kind) || (props.count === 1 && !props.templateMode && !props.linked)).map(value => {
  const plugin = pluginFor(value);
  return {
    value, label: actions[value], disabled: props.backgroundOnly ? !supportsBackground(value) : value === "browser",
    group: desktopStep(value)?.group ?? (["openUrl", "browser", "fill", "yunxiaoEdit"].includes(value) ? "网页" : "消息与服务"),
    badge: plugin && !props.plugins?.[plugin] ? "未启用" : undefined,
  };
}));
const notes: Partial<Record<ActionKind, string>> = {
  yunxiaoEdit: "请先在 Chrome 打开目标工作项。后台只复用原标签页，每步只写一个字段。",
  session: "确认后将指令与所选资料发给会话服务，可能产生费用。回复保存在本机执行记录。",
  feishuDocument: "预览时核对文档、位置和正文，确认后只追加，不覆盖原文。",
  feishuTable: "只填写核对过的空白行。执行时先预览差异，单独确认后写入并回读。",
  draft: "生成后在执行中心复制，到微信核对联系人并发送。",
  openUrl: "确认后会在 Chrome 中打开网页，可能切到前台。",
  fill: "字段填 name 或 id。复制结果到 Chrome 扩展，在同一地址确认后预填空白文本框，不会提交。",
  wecom: "发至已设置的企微群，展开变量后最多 2048 字节。",
  webhook: "向已设置的 HTTPS 地址发送 POST 请求，正文为 JSON 的 text 字段。",
  pipeline: "填写不含凭据和查询参数的 HTTPS 仓库地址。请核实流水线的目标环境，确认后按指定标签运行。",
  ai: "确认后将提示词和已替换的变量发送给启用的 AI 服务商，可能产生费用。",
  finish: "仅在触发时核对云效状态，匹配后完成待办。重复待办会按原规则生成下一期。不会持续轮询。",
};
function changeKind(kind: ActionKind) {
  const fresh = makeStep(kind);
  if (props.backgroundOnly) fresh.confirm = true;
  if (kind === "session") fresh.app = props.defaultService;
  if (isFeishuEdit(kind) && isFeishuEdit(step.value.kind)) {
    const current = step.value;
    if (kind !== "feishuAddRow" && current.kind !== "feishuAddRow") {
      step.value = { ...current, kind };
      return;
    }
    fresh.app = current.app;
    fresh.url = current.url;
    if (current.via) fresh.via = current.via;
    else delete fresh.via;
  }
  step.value = fresh;
}
function changeField(field: string) {
  if (step.value.field !== field) step.value = { ...makeStep("yunxiaoEdit"), url: step.value.url, field };
}
function insertVariable(variable: string) {
  const value = "{{" + variable + "}}";
  if (step.value.text.length + value.length <= 2000) step.value.text += value;
}
</script>

<template>
  <section :aria-label="'操作 ' + (index + 1)">
    <div class="step-head">
      <span>{{ index + 1 }}</span>
      <UiSelect :label="'第 '+(index+1)+' 步操作'" :model-value="step.kind" :options="options" search-label="筛选操作" @update:model-value="changeKind"/>
      <template v-if="count > 1">
        <button type="button" :aria-label="'上移第 '+(index+1)+' 步'" :disabled="index===0" @click="emit('move', -1)"><UiIcon name="arrow-up" :size="15"/></button>
        <button type="button" :aria-label="'下移第 '+(index+1)+' 步'" :disabled="index===count-1" @click="emit('move', 1)"><UiIcon name="arrow-down" :size="15"/></button>
        <button type="button" :aria-label="'移除第 '+(index+1)+' 步'" @click="emit('remove')"><UiIcon name="trash" :size="15"/></button>
      </template>
    </div>
    <p v-if="inactive" class="caution">请从「执行中心 → 插件」启用对应插件，再编辑此步骤。</p>
    <AutomationBrowser v-else-if="step.kind==='browser'" v-model="step" :previous="previous"/>
    <AutomationDesktop v-else-if="spec" v-model="step" :permission-revision="permissionRevision"/>
    <AutomationSession v-else-if="isFeishuEdit(step.kind) || step.kind==='session' || step.kind==='feishuTable' || step.kind==='feishuDocument'"
      v-model="step" :task-id="taskId" :previous="previous" :background-only="backgroundOnly"/>
    <p v-if="aiHint && needsProvider(step)" class="ai-setup">{{ aiHint }}</p>
    <label v-if="step.kind==='openUrl' || step.kind==='fill'">网页地址
      <input type="url" required v-model.trim="step.url" placeholder="https://" maxlength="4096" pattern="[Hh][Tt][Tt][Pp][Ss]://.+">
    </label>
    <label v-if="step.kind==='fill'">表单字段
      <input required v-model.trim="step.field" placeholder="例如 weeklyReport" maxlength="128" pattern="\S+">
    </label>
    <template v-if="step.kind==='createWorkitem'">
      <label>项目 ID<input required v-model.trim="step.projectId" maxlength="128" pattern="[A-Za-z0-9_\-]+"></label>
      <label>工作项类型 ID<input required v-model.trim="step.typeId" maxlength="128" pattern="[A-Za-z0-9_\-]+"></label>
      <label>负责人用户 ID<input required v-model.trim="step.assignee" maxlength="128" pattern="[A-Za-z0-9_\-]+"></label>
    </template>
    <template v-if="step.kind==='yunxiaoEdit'">
      <label>云效需求、任务或缺陷链接
        <input type="url" required v-model.trim="step.url" placeholder="https://devops.aliyun.com/projex/project/…" maxlength="4096">
      </label>
      <label>云效字段
        <UiSelect label="云效字段" :model-value="step.field" :options="yunxiaoEditFields" @update:model-value="changeField"/>
      </label>
      <label v-if="step.field==='effort'">工时登记日
        <input type="date" v-model="step.target" min="0001-01-01" max="9999-12-31" required>
      </label>
      <label :key="step.field">{{ step.field==='status' ? '状态标签' : yunxiaoEditFieldLabel(step.field) }}
        <input v-if="step.field==='status'" v-model.trim="step.text" placeholder="与云效页面的状态名称一致" maxlength="128" required>
        <input v-else-if="step.field==='effort'" v-model="step.text" inputmode="numeric" placeholder="例如 30" maxlength="10" required>
        <input v-else-if="step.field==='plannedStart' || step.field==='plannedFinish'" type="date" v-model="step.text"
          min="0001-01-01" max="9999-12-31" required>
        <textarea v-else v-model="step.text" placeholder="仅支持纯文本" rows="3" maxlength="2000" required></textarea>
      </label>
    </template>
    <template v-else-if="step.kind==='pipeline'">
      <label>流水线 ID<input required v-model.trim="step.pipelineId" inputmode="numeric" pattern="[1-9][0-9]*" maxlength="20"></label>
      <label>代码库地址<input type="url" required v-model.trim="step.repo" placeholder="https://" maxlength="2048" pattern="[Hh][Tt][Tt][Pp][Ss]://.+"></label>
      <label>发布标签<input required v-model.trim="step.tag" placeholder="例如 v1.8.0" maxlength="255"></label>
    </template>
    <template v-else-if="!inactive && textLabel(step.kind)">
      <label>{{ textLabel(step.kind) }}
        <input v-if="step.kind==='createWorkitem' || (parameter && !parameter.variables)"
          v-model.trim="step.text" :placeholder="parameter?.placeholder" maxlength="2000" required>
        <textarea v-else v-model="step.text" rows="2" maxlength="2000" required></textarea>
      </label>
      <details v-if="!parameter || parameter.variables">
        <summary>插入变量</summary>
        <div class="tokens">
          <button v-for="variable in ['待办.标题','待办.截止时间', ...(linked ? ['云效.编号','云效.标题','云效.状态'] : []), ...(acceptsPrevious(step.kind, previous, step.app) ? ['上一步.结果'] : [])]"
            :key="variable" type="button" :disabled="step.text.length + variable.length + 4 > 2000"
            @click="insertVariable(variable)">{{ variable }}</button>
        </div>
      </details>
    </template>
    <p v-if="previous==='session' && step.text.includes('{{上一步.结果}}') && !step.confirm" class="caution">使用会话结果时，请打开执行前确认。</p>
    <p v-if="previous==='browser' && step.kind==='session' && step.app!=='provider'" class="caution">
      为避免将网页指令交给本机执行，引用网页原文时请选择当前 AI 服务商。
    </p>
    <p v-else-if="previous==='browser' && (step.kind==='ai' || step.kind==='session') && step.text.includes('{{上一步.结果}}')" class="caution">
      将向模型发送上一步的网页结果，执行时请先核对原文。
    </p>
    <p v-if="isDesktopState(step.kind)">确认后核对控件状态。已符合要求时不重复操作，无法核实时停止。</p>
    <p v-else-if="backgroundOnly && step.kind==='appFill'">仅在后台写入，目标应用在前台或无法核对时停止。应用可能自动保存。</p>
    <p v-else-if="spec?.note || notes[step.kind]">{{ spec?.note || notes[step.kind] }}</p>
    <p v-if="spec?.foreground" class="caution">前台操作，可能切换窗口或移动指针。</p>
    <div v-if="backgroundOnly || mustConfirm(step.kind)" class="required"><UiIcon name="lock" :size="14"/> 执行前需确认</div>
    <label v-else class="checklabel"><input type="checkbox" class="switch" v-model="step.confirm">执行前确认</label>
    <p v-if="!step.confirm && (step.kind==='wecom'||step.kind==='webhook')" class="caution">触发后自动发送，保存前请核对连接和正文。</p>
  </section>
</template>

<style scoped>
.step-head, .tokens { display: flex; align-items: center; gap: 4px; }
.step-head span { color: var(--brand-ink); font-weight: 650; margin-right: 3px; }
.step-head .select-trigger { flex: 1; }
.step-head button:not(.select-trigger) { padding: 0; width: 26px; height: 30px; }
.step-head button:last-child:not(.select-trigger) { color: var(--danger); }
.tokens { flex-wrap: wrap; margin-top: 6px; }
.tokens button { padding: 5px 7px; font-size: 12px; }
.required, summary { color: var(--brand-ink); font-size: 12px; }
.caution { color: var(--warning); }
</style>
