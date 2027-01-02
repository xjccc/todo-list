<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from "vue";
import type { AiConfig } from "./assistant";
import { actions, automation, backgroundIssue, defaultTableChannel, makeStep, type FeishuEditKind, type Proposal } from "./automation";
import { missingKeyHint, noteAiCredential, setupHint, useAutomationAiHint } from "./useAutomationAi";
import { feishuLinkKind } from "./sessionSteps";
import { hasPrivateWebPrompt } from "./browserTask";
import { isBugUrl, isYunxiaoEditUrl } from "./yunxiao";
import { desktop } from "./desktop";
import { readAutomationImage, type ImageRejection } from "./automationImage";
import { useActivationGuard } from "./useActivationGuard";
import type { Plugins } from "./automationPlugins";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  plugins?: Plugins; backgroundOnly?: boolean; replacing: boolean; templateMode: boolean;
}>();
const prompt = defineModel<string>({ required: true });
const image = defineModel<string>("image", { required: true });
const rejection = defineModel<ImageRejection>("imageRejection");
const emit = defineEmits<{ edit: []; yunxiao: []; link: [proposal: Proposal]; builtin: [kind: "document" | "table" | "weekly" | "fixed"]; draft: [proposal: Proposal, local: boolean] }>();
const examples = [
  { name: "读取网页", icon: "window", text: "https://example.org 读取网页", mode: "background" },
  { name: "网页摘要", icon: "sparkles", text: "https://example.org 读取网页，然后用 AI 整理「提取待办」", mode: "background" },
  { name: "打开网址", mode: "regular", icon: "link", text: "截止时打开 https://example.org" },
  { name: "操作应用", mode: "regular", icon: "monitor", text: "截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」" },
  { name: "跨应用", icon: "layers", text: "在「笔记」中等待「正文」，读取「正文」，在「表单」的「姓名」填入上一步结果", mode: "both" },
  { name: "勾选", mode: "regular", icon: "check-square", text: "在「项目管理」中展开「筛选」，勾选「仅显示我的任务」，收起「筛选」" },
] as const;
const visibleExamples = computed(() => examples.filter(item =>
  item.mode === "both" || item.mode === (props.backgroundOnly ? "background" : "regular")));
const inputId = useId();
const input = ref<HTMLTextAreaElement>();
const fileInput = ref<HTMLInputElement>();
const reading = ref(false);
const generating = ref<"local" | "ai">();
const busy = computed(() => reading.value || !!generating.value);
defineExpose({ busy });
const { locked, guard } = useActivationGuard();
const error = ref("");
watch(() => props.backgroundOnly, () => { error.value = ""; });
const ai = shallowRef<AiConfig>();
const aiMessage = ref("");
const aiHint = useAutomationAiHint();
const choosingAi = ref(false);
const unsupportedImage = "当前模型不支持图片识别，请删除图片后继续。";
const unverifiedImage = "未能确认模型已读取图片，请删除图片后继续，或更换支持识图的模型。";
const imageError = ref("");
const imageReady = ref(false);
const checking = computed(() => !!(image.value && ai.value && !imageReady.value && !imageError.value));
const textOnly = computed(() => !image.value && !busy.value);
const aiBlocked = computed(() => busy.value || locked.value || !ai.value || !!image.value && !imageReady.value);
let disposed = false;
function rejectImage(message: string) {
  imageReady.value = false;
  imageError.value = message;
  if (ai.value) {
    const { profileId, model, revision } = ai.value;
    rejection.value = { profileId, model, revision, message };
  }
}

watch([image, ai], async ([data, config], _, onCleanup) => {
  imageReady.value = false;
  imageError.value = "";
  if (!data) {
    rejection.value = undefined;
    return;
  }
  if (!config) return;
  // Cancelling AI or parking this draft must not permit charging for the
  // same rejected request. Never carry a successful check across either.
  const failure = rejection.value;
  if (failure && failure.revision === config.revision && failure.profileId === config.profileId && failure.model === config.model) {
    imageError.value = failure.message;
    return;
  }
  rejection.value = undefined;
  let stale = false;
  onCleanup(() => { stale = true; });
  try {
    const supported = await automation.imageSupport(config);
    if (stale) return;
    if (supported === false) return rejectImage(unsupportedImage);
    if (supported !== true) throw Error();
    imageReady.value = true;
    guard();
  } catch {
    if (!stale) imageError.value = "暂时无法核对模型的图片能力，请取消 AI 后重试，或删除图片。";
  }
}, { flush: "sync" });

async function attach(files: FileList | null) {
  if (!files?.length || busy.value) return;
  if (image.value || files.length !== 1) {
    error.value = image.value ? "请先删除已有图片，再添加新图片。" : "一次只可添加一张图片。";
    return;
  }
  reading.value = true;
  error.value = "";
  try {
    const data = await readAutomationImage(files[0]);
    if (!disposed) image.value = data;
  } catch (reason) {
    if (!disposed) error.value = typeof reason === "string" ? reason : "无法读取图片，请选择有效的 PNG、JPEG 或 WebP 图片。";
  } finally {
    reading.value = false;
  }
}
function pickImage() {
  const picker = fileInput.value;
  if (!picker || !textOnly.value) return;
  picker.value = "";
  picker.click();
}
function pasteImage(event: ClipboardEvent) {
  if (!event.clipboardData?.files.length) return;
  event.preventDefault();
  void attach(event.clipboardData.files);
}
function removeImage() {
  if (busy.value) return;
  error.value = "";
  image.value = "";
  if (fileInput.value) fileInput.value.value = "";
  if (ai.value) guard();
  input.value?.focus({ preventScroll: true });
}

const description = computed(() => prompt.value.trim());
const linkKind = computed(() => feishuLinkKind(description.value));
const weeklyReady = computed(() => props.plugins?.session && props.plugins.feishu);
function editLink(kind: FeishuEditKind | "feishuDocument") {
  if (!linkKind.value || !props.plugins?.feishu || props.templateMode || props.replacing || !textOnly.value) return;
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
  disposed = true;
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
  if (!text || (source === "ai" ? aiBlocked.value : !textOnly.value)) return;
  if (source === "ai" && hasPrivateWebPrompt(text)) {
    error.value = "链接或描述可能包含凭证。请移除敏感内容并核对网址，未发送至 AI。";
    return;
  }
  const revision = aiRead;
  const attachment = image.value;
  generating.value = source;
  error.value = "";
  try {
    if (source === "ai" && !ai.value) return;
    const draft = source === "ai" && ai.value
      ? await automation.propose(text, ai.value, props.templateMode, attachment, props.backgroundOnly)
      : await automation.parse(text, props.backgroundOnly);
    if (disposed) return;
    if ((source === "ai" && revision !== aiRead) || attachment !== image.value || prompt.value.trim() !== text) {
      error.value = source === "ai" ? "AI 设置已变化，请核对服务商后重新生成。" : "内容已变化，请重新核对。";
      return;
    }
    if (!props.backgroundOnly && draft.steps.some(step => step.kind === "browser")) {
      error.value = "Chrome 后台网页需要开启「仅后台操作」。";
      return;
    }
    if (props.backgroundOnly) {
      error.value = backgroundIssue(draft.steps);
      if (error.value) return;
    }
    emit("draft", draft, source === "local");
  } catch (reason) {
    if (disposed || (source === "ai" && revision !== aiRead)) return;
    if (source === "ai") guard();
    const message = String(reason);
    if (attachment && (message === unsupportedImage || message === unverifiedImage)) rejectImage(message);
    else error.value = message;
  } finally { generating.value = undefined; }
}
</script>

<template>
  <form class="composer" @submit.prevent="generate('local')">
    <div class="panel-scroll" :inert="busy">
      <slot/>
      <section @paste="pasteImage" @dragover.prevent @drop.prevent="attach($event.dataTransfer?.files ?? null)">
        <div class="caption">
          <label :for="inputId"><strong>{{ templateMode ? "用一句话描述模板" : "想让电脑做什么？" }}</strong></label>
          <input type="file" ref="fileInput" hidden accept="image/png,image/jpeg,image/webp"
            aria-label="选择参考图片" @change="attach(fileInput?.files ?? null)">
          <span v-if="reading" role="status">正在读取图片…</span>
          <template v-else-if="image">
            <img :src="image" alt="参考图片">
            <button type="button" @click="removeImage">删除图片</button>
          </template>
          <button v-else type="button" title="选择一张图片，也可在输入框粘贴" @click="pickImage">
            <UiIcon name="photo" :size="15"/> 添加图片
          </button>
        </div>
        <textarea :id="inputId" ref="input" v-model="prompt" rows="3" aria-label="描述自动化需求" maxlength="2000"
          :placeholder="image ? '说明要参考图片做什么，例如按截图新增记录' : '粘贴链接，写下要改或新增的内容'"
          @input="error=''" />
        <template v-if="!choosingAi && !image && !reading">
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
            <p v-if="backgroundOnly">请补充要修改的字段和内容，后台不会打开网页。</p>
            <p v-else-if="isBugUrl(description)">只粘贴链接时，本机解析会生成「打开网页」。要联动状态，请在主窗或快速录入粘贴，粘贴即开始联动。</p>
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
        <p v-if="image && !choosingAi">图片仅用于 AI 起草，删除后可用本机解析。请勿上传敏感信息。</p>
        <p v-if="replacing">生成后会替换名称、触发方式和步骤。保存前可修改。</p>
        <p v-else-if="!choosingAi && !description && !image" class="preview-note">先预览，再决定是否保存。不会自动执行。</p>
      </section>
      <details v-if="!description && !choosingAi && !image && !reading">
        <summary>更多示例与模板</summary>
        <div class="examples">
          <button type="button" @click="illustrate('把 云效任务链接 的状态改为「处理中」', '云效任务链接')">
            <UiIcon name="edit" :size="14"/> 云效改状态
          </button>
          <button v-if="!templateMode" type="button" @click="illustrate('飞书链接 在「项目组」下查找「订单导出」，在「备注」追加「已确认」', '飞书链接')">
            <UiIcon name="plus" :size="14"/> 追加到单元格
          </button>
          <button v-if="backgroundOnly" type="button" @click="illustrate('在「笔记」中读取「正文」，然后新建 AI 会话「整理以下资料：{{上一步.结果}}」')">读取后整理</button>
          <button v-for="item in visibleExamples" type="button" :key="item.name" @click="illustrate(item.text)">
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
    <div v-if="choosingAi && !imageError" class="consent" role="status">
      <p v-if="checking">正在核对 {{ ai?.model }} 的图片识别能力…</p>
      <p v-else-if="ai && image">向 {{ ai.profileName }} · {{ ai.model }} 发送描述和 1 张图片（附识图校验码），可能产生费用。</p>
      <p v-else-if="ai">仅将上方描述（含链接）发送给 {{ ai.profileName }} · {{ ai.model }}，可能产生费用。请勿填写密钥。</p>
      <p v-else>{{ aiMessage }}</p>
    </div>
    <p role="alert" v-if="imageError || error" class="panel-error">{{ imageError || error }}</p>
    <footer>
      <button v-if="!choosingAi" type="button" :disabled="!textOnly" @click="textOnly && emit('edit')">{{ replacing ? "返回编辑" : "手动编排" }}</button>
      <button v-else type="button" :disabled="busy" @click="toggleAi">取消 AI</button>
      <button type="submit" :disabled="!description || !textOnly">{{ generating === 'local' ? "解析中…" : "本机解析" }}</button>
      <button v-if="!choosingAi" class="primary" type="button" :disabled="!description || busy" @click="toggleAi">
        <UiIcon name="sparkles" :size="15"/> {{ templateMode ? "用 AI 起草模板" : "AI 生成" }}
      </button>
      <button v-else-if="ai" class="primary" type="button" :disabled="!description || aiBlocked"
        @pointerdown="locked && guard()" @click="generate('ai')">{{ generating === 'ai' ? "生成中…" : templateMode ? "AI 生成模板" : "确认发送并起草" }}</button>
    </footer>
  </form>
</template>

<style scoped>
.composer { display: flex; flex-direction: column; min-height: 0; gap: 8px; }
section label strong { font-size: 14px; }
.caption { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.caption label { flex: 1; }
.caption button { display: inline-flex; align-items: center; gap: 4px; padding: 3px 5px; color: var(--brand-ink); }
.caption img { width: 34px; height: 26px; object-fit: contain; border-radius: 4px; background: var(--soft); }
.caption img + button { color: var(--danger); }
section textarea { line-height: 1.5; padding: 8px; }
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
  .composer .consent, .composer .panel-error { padding-block: 5px; }
  .composer .panel-error { text-wrap: balance; }
  .composer .preview-note, .composer .link-tip { display: none; }
  .composer summary { padding-block: 0; }
  .composer section { padding: 6px 8px; gap: 4px; }
  section label strong { font-size: 13px; }
  section textarea { height: 62px; padding: 6px; }
  .examples button { padding-block: 3px; }
  .link-actions { gap: 4px; }
}
</style>
