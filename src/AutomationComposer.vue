<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import type { AiConfig } from "./assistant";
import { actions, automation, defaultTableChannel, makeStep, type FeishuEditKind, type Proposal } from "./automation";
import { missingKeyHint, noteAiCredential, setupHint, useAutomationAiHint } from "./useAutomationAi";
import { feishuLinkKind } from "./sessionSteps";
import { isBugUrl, isYunxiaoEditUrl } from "./yunxiao";
import { desktop } from "./desktop";
import { useActivationGuard } from "./useActivationGuard";
import type { Plugins } from "./automationPlugins";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  plugins?: Plugins; replacing: boolean; templateMode: boolean;
}>();
const prompt = defineModel<string>({ required: true });
const emit = defineEmits<{ edit: []; yunxiao: []; link: [proposal: Proposal]; builtin: [kind: "document" | "table" | "weekly" | "fixed"]; draft: [proposal: Proposal, local: boolean] }>();
const examples = [
  { name: "打开网址", icon: "link", text: "截止时打开 https://example.org" },
  { name: "操作应用", icon: "monitor", text: "截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」" },
  { name: "跨应用", icon: "layers", text: "在「笔记」中等待「正文」，读取「正文」，在「表单」的「姓名」填入上一步结果" },
  { name: "勾选", icon: "check-square", text: "在「项目管理」中展开「筛选」，勾选「仅显示我的任务」，收起「筛选」" },
] as const;
const input = ref<HTMLTextAreaElement>();
const generating = ref<"local" | "ai">();
const busy = computed(() => !!generating.value);
defineExpose({ busy });
const { locked, guard } = useActivationGuard();
const error = ref("");
const ai = shallowRef<AiConfig>();
const aiMessage = ref("");
const aiHint = useAutomationAiHint();
const choosingAi = ref(false);
const description = computed(() => prompt.value.trim());
const linkKind = computed(() => feishuLinkKind(description.value));
const weeklyReady = computed(() => props.plugins?.session && props.plugins.feishu);
function editLink(kind: FeishuEditKind | "feishuDocument") {
  if (!linkKind.value || !props.plugins?.feishu || props.templateMode || props.replacing || busy.value) return;
  const channel = linkKind.value === "sheets" ? "cli" : defaultTableChannel();
  const step = { ...makeStep(kind, channel), url: description.value };
  emit("link", { name: actions[kind], trigger: "manual", offsetMinutes: 0, steps: [step] });
}

let aiRead = 0;
function invalidateDraftProvider() {
  aiRead++;
  ai.value = undefined;
  aiMessage.value = "";
  choosingAi.value = false;
}
onMounted(() => {
  input.value?.focus({ preventScroll: true });
  window.addEventListener("smart-prefs-changed", invalidateDraftProvider);
});
onBeforeUnmount(() => {
  aiRead++;
  window.removeEventListener("smart-prefs-changed", invalidateDraftProvider);
});

async function illustrate(text: string, selection?: string, length = selection?.length ?? 0) {
  prompt.value = text;
  error.value = "";
  await nextTick();
  input.value?.focus();
  const start = selection ? text.lastIndexOf(selection) : text.length;
  input.value?.setSelectionRange(start, start + length);
}
function illustrateStatus() {
  const status = isBugUrl(description.value) ? "处理中" : "待开发";
  return illustrate(description.value + "，状态改为「" + status + "」", status);
}
async function toggleAi() {
  if (busy.value) return;
  error.value = "";
  if (choosingAi.value) {
    invalidateDraftProvider();
    return;
  }
  choosingAi.value = true;
  const current = ++aiRead;
  aiMessage.value = "正在读取 AI 设置…";
  try {
    const settings = await desktop.aiSettings();
    if (current !== aiRead) return;
    noteAiCredential(settings);
    if (settings.config.enabled && settings.credentialSaved) {
      ai.value = settings.config;
      guard();
    } else if (settings.credentialSaved === null) {
      aiMessage.value = "无法确认系统凭据。可取消后重新选择 AI，也可在本机解析。";
    } else {
      aiMessage.value = settings.config.enabled && settings.credentialSaved === false
        ? missingKeyHint + "也可使用本机解析。" : setupHint;
    }
  } catch {
    if (current !== aiRead) return;
    aiMessage.value = "暂时无法读取 AI 设置，可在本机解析。";
  }
}
async function generate(source: "local" | "ai") {
  const text = prompt.value.trim();
  if (!text || busy.value || (source === "ai" && locked.value)) return;
  generating.value = source;
  error.value = "";
  try {
    if (source === "local") emit("draft", await automation.parse(text), true);
    else if (ai.value) {
      const revision = aiRead;
      const draft = await automation.propose(text, ai.value, props.templateMode);
      if (revision !== aiRead) {
        error.value = "AI 设置已变化，请核对服务商后重新生成。";
        return;
      }
      emit("draft", draft, false);
    }
  } catch (reason) {
    if (source === "ai") guard();
    error.value = String(reason);
  } finally { generating.value = undefined; }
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
            placeholder="粘贴链接，写下要改或新增的内容"
            @input="error=''" />
        </label>
        <template v-if="!choosingAi">
          <div v-if="!description" class="examples starters">
            <button v-if="!templateMode" type="button" @click="illustrate('飞书链接 查找「A-102」，把「状态」改为「已完成」', '飞书链接')">
              <UiIcon name="edit" :size="14"/> 查找并修改
            </button>
            <button v-if="!templateMode" type="button" @click="illustrate('飞书链接 新增一行「编号=A-103，状态=待处理」', '飞书链接')">
              <UiIcon name="rows" :size="14"/> 新增记录
            </button>
            <button type="button" @click="illustrate('飞书链接 在「会议记录」下追加正文「已确认」', '飞书链接')">
              <UiIcon name="document" :size="14"/> 追加正文
            </button>
          </div>
          <template v-else-if="isYunxiaoEditUrl(description)">
            <div class="examples">
              <button type="button" @click="illustrateStatus">修改状态</button>
              <button type="button" @click="illustrate(description + '，添加评论「」', '」', 0)">添加评论</button>
            </div>
            <p v-if="isBugUrl(description)">只粘贴链接时，本机解析会生成「打开网页」。要联动状态，请在主窗或快速录入粘贴，粘贴即开始联动。</p>
            <p v-else>需求仅支持手动编辑。请核对当前工作流中的状态名称。</p>
          </template>
          <template v-else-if="linkKind && !templateMode">
            <p :class="{ 'link-tip': plugins?.feishu && !replacing }">接着写“查找「A-102」，把「状态」改为「已完成」”</p>
            <div v-if="plugins?.feishu && !replacing" class="examples link-actions">
              <button type="button" @click="editLink('feishuSetCell')">修改单元格</button>
              <button type="button" @click="editLink('feishuAppendCell')">追加到单元格</button>
              <button type="button" @click="editLink('feishuAddRow')">新增记录</button>
              <button v-if="linkKind!=='sheets'" type="button" @click="editLink('feishuDocument')">追加正文</button>
            </div>
          </template>
          <p v-if="!plugins?.feishu && (linkKind || description.includes('.feishu.cn/'))">需要写入时，请在「执行中心 → 插件」开启飞书表格。</p>
          <p v-else-if="!weeklyReady && description.includes('飞书周报')">使用周报前，请在「插件」开启新建会话和飞书表格。</p>
        </template>
        <p v-if="replacing">生成后会替换名称、触发方式和步骤。保存前可修改。</p>
        <p v-else-if="!choosingAi && !description" class="preview-note">先预览，再决定是否保存。不会自动执行。</p>
      </section>
      <details v-if="!description && !choosingAi">
        <summary>更多示例与模板</summary>
        <div class="examples">
          <button type="button" @click="illustrate('把 云效任务链接 的状态改为「处理中」', '云效任务链接')">
            <UiIcon name="edit" :size="14"/> 云效改状态
          </button>
          <button v-if="!templateMode" type="button" @click="illustrate('飞书链接 在「项目组」下查找「订单导出」，在「备注」追加「已确认」', '飞书链接')">
            <UiIcon name="plus" :size="14"/> 追加到单元格
          </button>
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
        <p v-if="aiHint" class="ai-setup">{{ aiHint }}</p>
        <p v-if="!weeklyReady">使用周报前，请在「插件」开启新建会话和飞书表格。</p>
      </details>
    </div>
    <div v-if="choosingAi" class="consent" role="status">
      <p v-if="ai">仅将上方描述（含链接）发送给 {{ ai.profileName }} · {{ ai.model }}，可能产生费用。请勿填写密钥。</p>
      <p v-else>{{ aiMessage }}</p>
    </div>
    <p role="alert" v-if="error" class="panel-error">{{ error }}</p>
    <footer>
      <button v-if="!choosingAi" type="button" :disabled="busy" @click="emit('edit')">{{ replacing ? "返回编辑" : "手动编排" }}</button>
      <button v-else type="button" :disabled="busy" @click="toggleAi">取消 AI</button>
      <button type="submit" :disabled="!description || busy">{{ generating === 'local' ? "解析中…" : "本机解析" }}</button>
      <button v-if="!choosingAi" class="primary" type="button" :disabled="!description || busy" @click="toggleAi">
        <UiIcon name="sparkles" :size="15"/> {{ templateMode ? "用 AI 起草模板" : "AI 生成" }}
      </button>
      <button v-else-if="ai" class="primary" type="button" :disabled="!description || busy || locked"
        @pointerdown="locked && guard()" @click="generate('ai')">{{ generating === 'ai' ? "生成中…" : templateMode ? "AI 生成模板" : "确认发送并起草" }}</button>
    </footer>
  </form>
</template>

<style scoped>
.composer { display: flex; flex-direction: column; min-height: 0; gap: 8px; }
section label strong { font-size: 14px; }
section label textarea { line-height: 1.5; padding: 8px; margin-top: 4px; }
.examples { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--muted); }
.examples button { padding: 5px 8px; }
.starters button { padding-inline: 5px; }
.link-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
details p, details .examples { margin-top: 7px; }
.consent { background: var(--brand-soft); border-radius: var(--radius-group); padding: 8px; overflow: auto; max-height: 20vh; overflow-wrap: anywhere; }
footer button { padding-inline: 3px; font-size: 13px; }
.composer footer button.primary { flex: 1.45; }
footer .ui-icon { vertical-align: middle; }
summary { padding: 3px; }
@media (max-width: 355px) {
  .examples .ui-icon { display: none; }
  .examples { gap: 4px; }
  .examples button { padding-inline: 3px; }
}
@media (max-height: 380px) {
  .composer .panel-scroll > * + * { margin-top: 4px; }
  .composer .preview-note, .composer .link-tip { display: none; }
  .composer summary { padding-block: 0; }
  .composer section { padding: 6px 8px; gap: 4px; }
  section label strong { font-size: 13px; }
  section label textarea { height: 62px; padding: 6px; margin-top: 0; }
  .examples button { padding-block: 3px; }
  .link-actions { gap: 4px; }
}
</style>
