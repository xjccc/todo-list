<script setup lang="ts">
import { onMounted, ref, shallowRef } from "vue";
import type { AiConfig } from "./assistant";
import { automation, type Proposal } from "./automation";
import { useActivationGuard } from "./useActivationGuard";
import { desktop } from "./desktop";
import type { TableChannel } from "./sessionSteps";
import type { Plugins } from "./automationPlugins";
import UiIcon from "./UiIcon.vue";

defineProps<{ plugins?: Plugins; replacing: boolean }>();
const prompt = defineModel<string>({ required: true });
const emit = defineEmits<{ edit: []; weekly: [channel: TableChannel]; draft: [proposal: Proposal, local: boolean] }>();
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
let request = 0;
onMounted(() => input.value?.focus({ preventScroll: true }));

function illustrate(text: string) {
  prompt.value = text;
  error.value = "";
  input.value?.focus();
}
async function readAi(event: Event) {
  const current = ++request;
  ai.value = undefined;
  if (!(event.target instanceof HTMLDetailsElement) || !event.target.open) return;
  aiMessage.value = "正在读取 AI 设置…";
  try {
    const settings = await desktop.aiSettings();
    if (current !== request) return;
    if (settings.config.enabled && settings.credentialSaved) ai.value = settings.config;
    else aiMessage.value = "尚未启用 AI。可在设置中配置服务商和密钥，或直接使用本地解析。";
  } catch {
    if (current === request) aiMessage.value = "暂时无法读取 AI 设置。";
  }
}
async function generate(source: "local" | "ai") {
  const text = prompt.value.trim();
  if (!text || busy.value || (source === "ai" && locked.value)) return;
  busy.value = true;
  error.value = "";
  try {
    if (source === "local") emit("draft", await automation.parse(text), true);
    else if (ai.value) emit("draft", await automation.propose(text, ai.value), false);
  } catch (reason) {
    if (source === "ai") guard();
    error.value = String(reason);
  } finally { busy.value = false; }
}
</script>

<template>
  <form class="composer" @submit.prevent="generate('local')">
    <div class="panel-scroll" :inert="busy">
      <slot/>
      <section>
        <label>
          <strong>想让电脑做什么？</strong>
          <textarea ref="input" v-model="prompt" rows="3" aria-label="描述自动化需求" maxlength="2000"
            placeholder="说说触发时间和操作，或直接粘贴 HTTPS 网址，每行一个。" @input="error=''" />
        </label>
        <div v-if="!prompt.trim()" class="examples">
          <span>示例</span>
          <button v-for="item in examples" type="button" :key="item.name" @click="illustrate(item.text)">
            <UiIcon :name="item.icon" :size="14"/> {{ item.name }}
          </button>
          <button v-if="plugins?.session" type="button" @click="illustrate(plugins.desktop ? '在「笔记」中读取「正文」，然后新建 Codex 会话「整理以下资料：{{上一步.结果}}」' : '新建 AI 会话「整理以下待办：{{待办.标题}}」')">
            <UiIcon name="bot" :size="14"/> 新建会话
          </button>
          <button v-if="!replacing" type="button" :disabled="!plugins?.session || !plugins.feishu" @click="emit('weekly', 'chrome')">
            <UiIcon name="monitor" :size="14"/> Chrome 周报
          </button>
          <button v-if="!replacing" type="button" :disabled="!plugins?.session || !plugins.feishu" @click="emit('weekly', 'cli')">
            <UiIcon name="rows" :size="14"/> 飞书周报
          </button>
        </div>
        <template v-if="!prompt.trim() && !replacing && plugins">
          <p v-if="!plugins.session || !plugins.feishu">使用周报前，请在「插件」开启新建会话和飞书表格。</p>
          <p v-else>周报按周选取本机待办，可勾选或手动补充。向 AI 发送资料和写入飞书前分别确认。</p>
        </template>
        <p v-if="replacing">生成后会替换名称、触发方式和步骤。保存前可修改。</p>
        <p v-else class="local">在本机解析，预览时不会执行。</p>
      </section>
      <details @toggle="readAi">
        <summary><UiIcon name="sparkles" :size="15"/> 用 AI 起草操作</summary>
        <p v-if="ai">仅将上方描述发送给 {{ ai.profileName }} · {{ ai.model }}，可能产生费用。请勿填写密钥等敏感信息。</p>
        <p v-else>{{ aiMessage }}</p>
        <p v-if="ai">可在「插件」中调整 AI 能使用的操作。生成草稿不会执行步骤。</p>
        <button v-if="ai" class="wide" type="button" :disabled="!prompt.trim() || busy || locked" @pointerdown="locked && guard()" @click="generate('ai')">确认发送并起草</button>
      </details>
    </div>
    <p role="alert" v-if="error" class="panel-error">{{ error }}</p>
    <footer>
      <button type="button" :disabled="busy" @click="emit('edit')">{{ replacing ? "返回编辑" : "手动编排" }}</button>
      <button class="primary" type="submit" :disabled="!prompt.trim() || busy">{{ busy ? "正在生成…" : "生成预览" }}</button>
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
