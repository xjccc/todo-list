<script setup lang="ts">
import { actions, isDesktop, makeStep, mustConfirm, type ActionKind, type Step } from "./automation";
import AutomationDesktop from "./AutomationDesktop.vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

defineProps<{ index: number; count: number; linked: boolean; permissionRevision: number }>();
const step = defineModel<Step>({ required: true });
const emit = defineEmits<{ remove: []; move: [by: number] }>();
const options = (Object.keys(actions) as ActionKind[]).map(value => ({ value, label: actions[value] }));
const textLabels: Partial<Record<ActionKind, string>> = {
  draft: "微信草稿", wecom: "通知内容", webhook: "消息正文", ai: "AI 提示词",
  createWorkitem: "工作项标题", fill: "填写内容", appFill: "填入内容",
} as const;
const notes: Partial<Record<ActionKind, string>> = {
  draft: "生成后在执行中心复制，到微信核对联系人并发送。",
  appCheck: "找不到指定控件或出现重名时，将停止后续步骤。",
  appFill: "优先向支持后台插入的空文本框写入。若显示后台替换，原有内容会被覆盖，请先核对。",
  appClick: "点击可能发送消息或提交数据，请核对目标。",
  openUrl: "在 Google Chrome 中打开此 HTTPS 地址。",
  fill: "字段填 name 或 id。复制结果到 Chrome 扩展，在同一地址确认后预填空白文本框，不会提交。",
  wecom: "发至已设置的企微群，展开变量后最多 2048 字节。",
  webhook: "向已设置的 HTTPS 地址发送 POST 请求，正文为 JSON 的 text 字段。",
  pipeline: "填写不含凭据和查询参数的 HTTPS 仓库地址。请核实流水线的目标环境，确认后按指定标签运行。",
  ai: "确认后将提示词和已替换的变量发送给启用的 AI 服务商，可能产生费用。",
  finish: "仅在触发时核对云效状态，匹配后完成待办。重复待办会按原规则生成下一期。不会持续轮询。",
};
function changeKind(kind: ActionKind) {
  step.value = makeStep(kind);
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
      <UiSelect :label="'第 '+(index+1)+' 步操作'" :model-value="step.kind" :options="options" @update:model-value="changeKind"/>
      <template v-if="count > 1">
        <button type="button" :aria-label="'上移第 '+(index+1)+' 步'" :disabled="index===0" @click="emit('move', -1)"><UiIcon name="arrow-up" :size="15"/></button>
        <button type="button" :aria-label="'下移第 '+(index+1)+' 步'" :disabled="index===count-1" @click="emit('move', 1)"><UiIcon name="arrow-down" :size="15"/></button>
        <button type="button" :aria-label="'移除第 '+(index+1)+' 步'" @click="emit('remove')"><UiIcon name="trash" :size="15"/></button>
      </template>
    </div>
    <AutomationDesktop v-if="isDesktop(step.kind)" v-model="step" :permission-revision="permissionRevision"/>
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
    <template v-if="step.kind==='pipeline'">
      <label>流水线 ID<input required v-model.trim="step.pipelineId" inputmode="numeric" pattern="[1-9][0-9]*" maxlength="20"></label>
      <label>代码库地址<input type="url" required v-model.trim="step.repo" placeholder="https://" maxlength="2048" pattern="[Hh][Tt][Tt][Pp][Ss]://.+"></label>
      <label>发布标签<input required v-model.trim="step.tag" placeholder="例如 v1.8.0" maxlength="255"></label>
    </template>
    <template v-else-if="step.kind in textLabels">
      <label>{{ textLabels[step.kind] }}
        <input v-if="step.kind==='createWorkitem'" v-model.trim="step.text" maxlength="2000" required>
        <textarea v-else v-model="step.text" rows="2" maxlength="2000" required></textarea>
      </label>
      <details>
        <summary>插入变量</summary>
        <div class="tokens">
          <button v-for="variable in ['待办.标题','待办.截止时间', ...(linked ? ['云效.编号','云效.标题','云效.状态'] : []), ...(index ? ['上一步.结果'] : [])]"
            :key="variable" type="button" :disabled="step.text.length + variable.length + 4 > 2000"
            @click="insertVariable(variable)">{{ variable }}</button>
        </div>
      </details>
    </template>
    <p v-if="notes[step.kind]">{{ notes[step.kind] }}</p>
    <div v-if="mustConfirm(step.kind)" class="required"><UiIcon name="lock" :size="14"/> 需要逐次确认</div>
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
