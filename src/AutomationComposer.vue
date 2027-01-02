<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import type { AiConfig } from "./assistant";
import { automation, type Proposal } from "./automation";
import { missingKeyHint, noteAiCredential, setupHint, useAutomationAiHint } from "./useAutomationAi";
import { desktop } from "./desktop";
import { useActivationGuard } from "./useActivationGuard";
import type { Plugins } from "./automationPlugins";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  plugins?: Plugins; replacing: boolean; templateMode: boolean;
}>();
const prompt = defineModel<string>({ required: true });
const emit = defineEmits<{ edit: []; yunxiao: []; builtin: [kind: "document" | "table" | "weekly" | "fixed"]; draft: [proposal: Proposal, local: boolean] }>();
const examples = [
  { name: "打开网址", icon: "link", text: "截止时打开 https://example.org" },
  { name: "操作应用", icon: "monitor", text: "截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」" },
  { name: "跨应用", icon: "layers", text: "在「笔记」中等待「正文」，读取「正文」，在「表单」的「姓名」填入上一步结果" },
  { name: "勾选", icon: "check-square", text: "在「项目管理」中展开「筛选」，勾选「仅显示我的任务」，收起「筛选」" },
] as const;
const input = ref<HTMLTextAreaElement>();
const busy = ref(false);
defineExpose({ busy });
const { locked, guard } = useActivationGuard();
const error = ref("");
const ai = shallowRef<AiConfig>();
const aiMessage = ref("");
const aiHint = useAutomationAiHint();
const aiDetails = ref<HTMLDetailsElement>();
let aiRead = 0;
function invalidateDraftProvider() {
  aiRead++;
  ai.value = undefined;
  aiMessage.value = "";
  if (aiDetails.value) aiDetails.value.open = false;
}
onMounted(() => {
  input.value?.focus({ preventScroll: true });
  window.addEventListener("smart-prefs-changed", invalidateDraftProvider);
});
onBeforeUnmount(() => {
  aiRead++;
  window.removeEventListener("smart-prefs-changed", invalidateDraftProvider);
});

function illustrate(text: string) {
  prompt.value = text;
  error.value = "";
  input.value?.focus();
}
async function onToggle(event: Event) {
  const details = event.target;
  const current = ++aiRead;
  if (!(details instanceof HTMLDetailsElement) || !details.open) {
    aiMessage.value = "";
    ai.value = undefined;
    return;
  }
  ai.value = undefined;
  aiMessage.value = "正在读取 AI 设置…";
  try {
    const settings = await desktop.aiSettings();
    if (current !== aiRead || !details.open) return;
    noteAiCredential(settings);
    if (settings.config.enabled && settings.credentialSaved) {
      ai.value = settings.config;
      if (props.templateMode) guard();
    } else if (settings.credentialSaved === null) {
      aiMessage.value = "无法确认系统凭据。可收起后重新展开重试，也可在本机解析。";
    } else {
      aiMessage.value = settings.config.enabled && settings.credentialSaved === false
        ? missingKeyHint + "也可使用本机解析。" : setupHint;
    }
  } catch {
    if (current !== aiRead) return;
    aiMessage.value = "暂时无法读取 AI 设置，可在本机解析。";
  }
  await nextTick();
  if (details.open && details.isConnected && document.activeElement !== input.value)
    details.scrollIntoView({ block: "nearest" });
}
async function generate(source: "local" | "ai") {
  const text = prompt.value.trim();
  if (!text || busy.value || (source === "ai" && locked.value)) return;
  busy.value = true;
  error.value = "";
  try {
    if (source === "local") emit("draft", await automation.parse(text), true);
    else if (ai.value) emit("draft", await automation.propose(text, ai.value, props.templateMode), false);
  } catch (reason) {
    if (source === "ai") guard();
    error.value = String(reason);
  } finally { busy.value = false; }
}
</script>

<template>
  <form class="composer" @submit.prevent="generate('local')">
    <div class="panel-scroll" :inert="busy">
      <slot v-if="!templateMode"/>
      <section>
        <label>
          <strong>{{ templateMode ? "用一句话描述模板" : "想让电脑做什么？" }}</strong>
          <textarea ref="input" v-model="prompt" rows="3" aria-label="描述自动化需求" maxlength="2000"
            :placeholder="templateMode && ai ? '例如，完成待办时，帮我起草一条带待办标题的微信消息。' : '可直接粘贴 HTTPS 网址，或试试「截止时打开 https://example.org」'"
            @input="error=''" />
        </label>
        <div v-if="!prompt.trim()" class="examples">
          <span>示例</span>
          <button v-for="item in examples" type="button" :key="item.name" @click="illustrate(item.text)">
            <UiIcon :name="item.icon" :size="14"/> {{ item.name }}
          </button>
          <button v-if="!replacing" type="button" @click="emit('yunxiao')">
            <UiIcon name="edit" :size="14"/> 编辑云效工作项
          </button>
          <button v-if="plugins?.session" type="button" @click="illustrate(plugins.desktop ? '在「笔记」中读取「正文」，然后新建 Codex 会话「整理以下资料：{{上一步.结果}}」' : '新建 AI 会话「整理以下待办：{{待办.标题}}」')">
            <UiIcon name="bot" :size="14"/> 新建会话
          </button>
          <button v-if="!replacing" type="button" :disabled="!plugins?.feishu" @click="emit('builtin', 'document')">
            <UiIcon name="edit" :size="14"/> 追加飞书正文
          </button>
          <button v-if="!replacing && !templateMode" type="button" :disabled="!plugins?.feishu" @click="emit('builtin', 'fixed')">
            <UiIcon name="rows" :size="14"/> 固定内容填表
          </button>
          <button v-if="!replacing" type="button" :disabled="!plugins?.session || !plugins.feishu" @click="emit('builtin', 'table')">
            <UiIcon name="rows" :size="14"/> 自定义填表
          </button>
          <button v-if="!replacing" type="button" :disabled="!plugins?.session || !plugins.feishu" @click="emit('builtin', 'weekly')">
            <UiIcon name="calendar" :size="14"/> 飞书周报
          </button>
        </div>
        <template v-if="!prompt.trim() && !replacing && plugins">
          <p v-if="aiHint && !ai && !aiMessage" class="ai-setup">{{ aiHint }}</p>
          <p v-if="!plugins.session || !plugins.feishu">使用周报前，请在「插件」开启新建会话和飞书表格。</p>
          <p v-else>周报默认按周选取待办，也可关闭按周选取，改用自定义资料和指令。向 AI 发送资料和写入飞书前分别确认。</p>
        </template>
        <p v-if="replacing">生成后会替换名称、触发方式和步骤。保存前可修改。</p>
        <p v-else-if="templateMode">先预览步骤，再修改或复制给他人。不会自动执行。</p>
        <p v-else class="local">在本机解析，预览时不会执行。</p>
      </section>
      <details ref="aiDetails" @toggle="onToggle">
        <summary><UiIcon name="sparkles" :size="15"/> {{ templateMode ? "用 AI 起草模板" : "用 AI 起草操作" }}</summary>
        <p v-if="ai">仅将上方描述发送给 {{ ai.profileName }} · {{ ai.model }}，可能产生费用。请勿填写密钥等敏感信息。</p>
        <p v-else>{{ aiMessage }}</p>
        <p v-if="ai">可在「插件」中调整 AI 能使用的操作。生成草稿不会执行步骤。</p>
        <button v-if="ai" class="wide" type="button" :disabled="!prompt.trim() || busy || locked"
          @pointerdown="locked && guard()" @click="generate('ai')">{{ templateMode ? "AI 生成模板" : "确认发送并起草" }}</button>
      </details>
    </div>
    <p role="alert" v-if="error" class="panel-error">{{ error }}</p>
    <footer>
      <button type="button" :disabled="busy" @click="emit('edit')">{{ replacing ? "返回编辑" : "手动编排" }}</button>
      <button type="submit" class="primary" :disabled="!prompt.trim() || busy">
        {{ templateMode ? "本机解析" : busy ? "正在生成…" : "生成预览" }}
      </button>
    </footer>
  </form>
</template>

<style scoped>
.composer { display: flex; flex-direction: column; min-height: 0; gap: 8px; }
section label strong { font-size: 15px; }
section label textarea { line-height: 1.6; padding: 10px; margin-top: 4px; }
.examples { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--muted); }
.examples button { color: var(--brand-ink); padding: 5px 8px; border-radius: 14px; }
details p, details button { margin-top: 7px; }
summary { padding: 3px; }
@media (max-width: 355px) {
  .examples .ui-icon { display: none; }
  .examples { gap: 4px; }
  .examples button { padding-inline: 3px; }
}
@media (max-height: 380px) {
  .composer .panel-scroll > * + * { margin-top: 4px; }
  .composer .local { display: none; }
  .composer summary { padding-block: 0; }
  .composer section { padding: 6px 8px; gap: 4px; }
  section label strong { font-size: 13px; }
  section label textarea { height: 62px; padding: 6px; margin-top: 0; }
  .examples button { padding-block: 3px; }
}
</style>
