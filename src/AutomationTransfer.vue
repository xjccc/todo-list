<script setup lang="ts">
import { needsProvider, useAutomationAiHint } from "./useAutomationAi";
import { computed, ref, watch } from "vue";
import { triggerLabel, type Rule } from "./automation";
import { pluginIssue, type Plugins } from "./automationPlugins";
import { isTemplateDescription, newTemplate, parseTemplate, prepareTemplate, summarizeStep, type Transfer } from "./templateTransfer";

const aiHint = useAutomationAiHint();
const props = defineProps<{ source?: Rule; plugins?: Plugins; busy: boolean }>();
const emit = defineEmits<{
  copy: [content: string]; edit: [rule: Rule]; describe: [text: string]; dirty: [value: boolean];
}>();
const includeText = ref(false);
const raw = ref<HTMLDetailsElement>();
const pasted = ref("");
const item = ref("");
const status = ref("");
watch(pasted, value => {
  item.value = status.value = "";
  emit("dirty", !!value.trim());
});
const result = computed<{ plan?: Transfer; content?: string; description?: string; issue?: string }>(() => {
  try {
    if (props.source) return prepareTemplate(props.source, includeText.value);
    if (isTemplateDescription(pasted.value)) return { description: pasted.value.trim() };
    if (pasted.value.trim()) return { plan: parseTemplate(pasted.value) };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : "无法读取模板。" };
  }
  return {};
});
const plan = computed(() => result.value.plan);
const steps = computed(() => plan.value?.steps.map(summarizeStep));
const missing = computed(() => !props.source && plan.value && pluginIssue(props.plugins, plan.value.steps));
const ready = computed(() => {
  if (props.busy || missing.value) return false;
  if (props.source) return !!result.value.content;
  if (result.value.description) return true;
  if (!plan.value) return false;
  if (plan.value.link && !/^[a-zA-Z0-9_-]{1,128}$/.test(item.value)) return false;
  return plan.value.link !== "status" || !!status.value;
});
function proceed(event: MouseEvent) {
  if (!ready.value || event.detail > 1) return;
  if (result.value.content) {
    // Keep the manual copy fallback visible if clipboard access fails.
    if (raw.value) raw.value.open = true;
    emit("copy", result.value.content);
  } else if (result.value.description) emit("describe", result.value.description);
  else if (plan.value) emit("edit", newTemplate(plan.value, item.value, status.value));
}
</script>

<template>
  <div class="panel-scroll" :inert="busy">
    <template v-if="source">
      <p>默认只分享步骤、时间和变量。复制后，对方可直接导入模板，再补充自己的信息。</p>
      <label class="checklabel">
        <input type="checkbox" class="switch" v-model="includeText">附带可复用文字
      </label>
      <p v-if="includeText" class="warning">请逐项核对名称、指令、正文、应用、控件和表格字段，避免分享私人信息。</p>
    </template>
    <template v-else>
      <details open>
        <summary>模板内容</summary>
        <textarea aria-label="模板内容" v-model="pasted" :rows="plan ? 2 : 3" placeholder="粘贴对方复制的模板，或描述想要的操作"
          autocomplete="off" spellcheck="false" autocapitalize="off"/>
      </details>
      <p v-if="result.description">将描述带入编辑器，可在本机解析，或确认后交给 AI 起草。此处不会发送或执行。</p>
      <p v-else-if="!plan && !result.issue">导入后可按自己的需要修改，保存为新模板。</p>
    </template>
    <section v-if="plan">
      <div>
        <strong>{{ plan.name }}</strong>
        <p>{{ triggerLabel(plan) }} · {{ plan.steps.length }} 步 · {{ source ? "即将分享" : "导入副本，不会执行" }}</p>
      </div>
      <p v-if="plan.steps.some(step => step.kind==='browser')">网页步骤只分享操作类型。请在本机补充地址、控件名称和内容，执行时单独授权。</p>
      <p v-if="!source && aiHint && plan.steps.some(needsProvider)" class="ai-setup">{{ aiHint }}</p>
      <ol>
        <li v-for="(step, index) in steps" :key="index">
          <strong>{{ step.title }}</strong>
          <p v-for="(detail, i) in step.details" :key="i" class="detail">{{ detail }}</p>
          <p v-if="step.missing.length" class="required">需补充{{ step.missing.join("、") }}</p>
        </li>
      </ol>
      <p v-if="source && plan.link">对方需填写云效工作项 ID{{ plan.link==='status' ? " 和状态条件" : "" }}。</p>
      <template v-if="!source">
        <p v-if="plan.steps.some(step => step.source==='week')" class="warning">继续编辑时会在本机按周筛选待办，请核对范围。</p>
        <label v-if="plan.link">本人的云效工作项 ID
          <input v-model.trim="item" maxlength="128" placeholder="使用你的工作项替换原关联">
        </label>
        <label v-if="plan.link==='status'">只在以下状态执行
          <input v-model.trim="status" maxlength="128" placeholder="请重新指定状态条件">
        </label>
      </template>
    </section>
    <p v-if="source">不会复制连接、授权、链接、文档内标题或待办资料。</p>
    <details v-if="result.content" ref="raw">
      <summary>查看模板原文</summary>
      <textarea aria-label="即将复制的内容" readonly rows="5" :value="result.content" spellcheck="false"
        @focus="($event.target as HTMLTextAreaElement).select()"/>
    </details>
  </div>
  <p v-if="result.issue || missing" class="panel-error" role="alert">{{ result.issue || missing }}</p>
  <footer>
    <button type="button" class="primary" :disabled="!ready" @click="proceed">
      {{ source ? "复制到剪贴板" : result.description ? "用描述创建" : "继续编辑" }}
    </button>
  </footer>
</template>

<style scoped>
textarea { width: 100%; margin-top: 4px; line-height: 1.5; }
textarea[readonly] { font: 12px/1.5 ui-monospace, monospace; }
ol { display: grid; gap: 8px; padding-inline-start: 20px; margin: 0; }
li::marker, p.required { color: var(--brand-ink); }
p.detail { white-space: pre-wrap; user-select: text; }
p.warning { color: var(--warning); }
</style>
