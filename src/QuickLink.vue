<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { autoPreview, openLink, readLink, type LinkPreview } from "./taskLink";
import { readSmartPrefs, recognizeEntry, type SmartPrefs } from "./smartApi";
import { validDeadline, type Deadline } from "./tasks";
import { useChromeAccess } from "./useChromeAccess";
import { useActivationGuard } from "./useActivationGuard";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ raw: string; url: URL; canUseChrome: boolean; disabled: boolean }>();
const emit = defineEmits<{ add: [url: string, title: string, deadline: Deadline] }>();
const { locked, guard } = useActivationGuard();
const showDeadline = ref(false);
const page = shallowRef<LinkPreview>();
const phase = ref<"preview" | "chrome" | "ai">("preview");
const panel = ref<HTMLElement>();
const dateInput = ref<HTMLInputElement>(), timeInput = ref<HTMLInputElement>();
// The trigger is removed on phase changes. Keep Escape inside the quick window.
watch(phase, () => panel.value?.focus({ preventScroll: true }), { flush: "post" });
const waiting = ref("");
const error = ref("");
const title = ref(""), date = ref(""), time = ref("");
const aiPrefs = shallowRef<SmartPrefs>();
const excerpt = ref("");
const details = computed(() => [page.value?.status, page.value?.author, page.value?.price].filter(Boolean).join(" · "));
const { checking, access, denied, checkAccess, openSettings, resetAccess } = useChromeAccess(guard);
const unavailable = computed(() => props.disabled || checking.value || !!waiting.value || locked.value);
const length = computed(() => Array.from(props.raw).length);
const room = computed(() => 2000 - length.value - 2);
const validTitle = computed(() => !!title.value.trim() && Array.from(title.value.trim()).length <= room.value);
let active = true;

onMounted(() => {
  if (!autoPreview(props.url)) return;
  // Pause the debounce under the click guard or batch dialog. Never re-read an edited card.
  const stop = watch(() => props.disabled, (disabled, _, onCleanup) => {
    if (disabled) return;
    waiting.value = "准备读取公开网页…";
    const timer = window.setTimeout(() => {
      stop();
      if (!active || props.disabled || document.hidden) { waiting.value = ""; return; }
      void read("public", true);
    }, 550);
    onCleanup(() => window.clearTimeout(timer));
  }, { immediate: true });
});
// The parent keys this component by exact input. Never apply a late result
// to a new link or submit an automatic write.
onBeforeUnmount(() => { active = false; });

async function read(via: "public" | "chrome", automatic = false) {
  resetAccess();
  error.value = "";
  waiting.value = via === "chrome" ? "正在读取对应的 Chrome 标签页…" : "正在读取公开网页…";
  try {
    const result = await readLink(props.raw, via);
    if (!active) return;
    phase.value = "preview";
    page.value = result;
    title.value = Array.from(result.title || props.url.hostname).slice(0, Math.max(0, room.value)).join("");
    date.value = time.value = "";
    showDeadline.value = false;
    if (!automatic) guard();
  } catch (cause) { error.value = String(cause); }
  finally { waiting.value = ""; }
}
async function open() {
  error.value = "";
  try { await openLink(props.raw); }
  catch (cause) { error.value = String(cause); }
}
async function reviewAI() {
  const source = page.value;
  if (!source || unavailable.value) return;
  error.value = "";
  waiting.value = "正在核对 AI 设置…";
  try {
    const prefs = await readSmartPrefs();
    if (!active) return;
    if (!prefs.ready || prefs.mode === "local") {
      error.value = "请先在智能录入中配置并启用 AI。";
      return;
    }
    aiPrefs.value = prefs;
    const text = [source.title, source.description, source.text].filter(Boolean);
    excerpt.value = Array.from([...new Set(text)].join("\n")).slice(0, 1800).join("");
    phase.value = "ai";
    guard();
  } catch { error.value = "无法读取 AI 设置，已保留网页预览。"; }
  finally { waiting.value = ""; }
}
async function extract() {
  if (!aiPrefs.value || unavailable.value || !excerpt.value.trim()) return;
  waiting.value = "正在提取待办…";
  error.value = "";
  try {
    const result = await recognizeEntry(excerpt.value.trim().replace(/[\r\n]+/g, " "), true, aiPrefs.value);
    if (!active) return;
    if (!result.title.trim() || !validDeadline(result.dueDate, result.dueTime)) throw Error("请核对提取结果");
    title.value = result.title.trim();
    date.value = result.dueDate ?? "";
    time.value = result.dueTime ?? "";
    showDeadline.value = !!date.value;
    guard();
    phase.value = "preview";
  } catch (cause) { error.value = String(cause).slice(0, 100); }
  finally { waiting.value = ""; }
}
function add(original = false) {
  if (props.disabled || locked.value || phase.value !== "preview" || length.value > 2000) return;
  if (!original && (unavailable.value || !page.value || !validTitle.value)) return;
  if (!original && showDeadline.value) {
    for (const [control, value] of [[dateInput.value, date.value], [timeInput.value, time.value]] as const) {
      if (!control?.validity.valid || control.value !== value) {
        error.value = "请补全或清空截止日期和时间";
        control?.focus();
        return;
      }
    }
  }
  const dueDate = original ? null : date.value || null;
  const dueTime = original ? null : time.value || null;
  if (!validDeadline(dueDate, dueTime)) { error.value = "请核对截止时间"; return; }
  emit("add", props.raw, original ? props.raw : title.value.trim() + "  " + props.raw, {dueDate, dueTime});
}
function back() { resetAccess(); phase.value = "preview"; error.value = ""; }
function escape() {
  if (phase.value === "preview") return false;
  if (!waiting.value) back();
  return true;
}
defineExpose({ add, escape, phase, hasPreview: computed(() => !!page.value), error });
</script>

<template>
  <section ref="panel" tabindex="-1" class="link-card" aria-label="网页预览">
    <header>
      <img v-if="page?.icon" :src="page.icon" alt="" width="16" height="16" />
      <UiIcon v-else name="link" :size="16"/>
      <div class="origin">
        <strong dir="ltr">{{ url.hostname }}</strong>
        <small v-if="page" class="source">{{ page.viaProxy === undefined ? 'Chrome' : page.viaProxy ? '系统代理' : '公开直连' }}</small>
      </div>
      <button type="button" :disabled="disabled" @click="open">打开网页</button>
    </header>
    <template v-if="phase==='chrome'">
      <p>仅读取普通窗口中唯一匹配的标签页。请先打开原链接，可留在后台。</p>
      <p v-if="access" :role="denied ? 'alert' : 'status'" :class="{ problem: denied }">{{ access }}</p>
      <p class="permission">macOS 需允许控制 Chrome
        <button type="button" :disabled="unavailable" @click="error=''; openSettings()">打开自动化设置</button>
      </p>
      <p>Chrome 菜单「显示 → 开发者 → 允许来自 Apple 事件的 JavaScript」。</p>
      <div class="actions">
        <button type="button" :disabled="!!waiting" @click="back">返回</button>
        <button type="button" data-chrome-check :disabled="unavailable" @click="panel?.focus({ preventScroll: true }); error=''; checkAccess()">检测权限</button>
        <button type="button" class="primary" :disabled="unavailable" @click="read('chrome')">确认读取</button>
      </div>
    </template>
    <template v-else-if="phase==='ai'">
      <p>仅将下方文字发送给 {{ aiPrefs?.providerLabel }}，可能产生费用。请先删去敏感内容。</p>
      <textarea v-model="excerpt" rows="3" maxlength="2000" :disabled="unavailable" aria-label="待发送的网页节选"/>
      <div class="actions">
        <button type="button" :disabled="unavailable" @click="back">返回</button>
        <button type="button" class="primary" :disabled="unavailable || !excerpt.trim()" @click="extract">确认发送并提取</button>
      </div>
    </template>
    <template v-else>
      <div v-if="page" class="summary">
        <img v-if="page.image" :src="page.image" alt="" width="58" height="58" />
        <div>
          <input type="text" aria-label="网页待办标题" v-model="title" :disabled="unavailable"
            :title="title" placeholder="输入待办标题" @keydown.enter.prevent="!$event.isComposing && !$event.repeat && add()"/>
          <p v-if="!page.title && title === url.hostname" class="details">网页未提供标题，暂用域名，可修改</p>
          <p v-if="details" class="details" :title="details">{{ details }}</p>
          <p v-if="page.description || page.text" class="description" :title="page.description || page.text">{{ page.description || page.text }}</p>
        </div>
      </div>
      <p v-else-if="!waiting && !error">可匿名读取公开网页。{{ canUseChrome ? "登录后才可见的内容请从 Chrome 读取。" : "需要登录时可仅添加链接。" }}</p>
      <div v-if="page" class="deadline">
        <button v-if="!showDeadline" class="optional-date" type="button" :disabled="unavailable" @click="showDeadline=true">
          <UiIcon name="calendar" :size="14"/>设置截止日期
        </button>
        <input v-if="showDeadline" ref="dateInput" type="date" aria-label="网页待办截止日期" v-model="date" min="0001-01-01" max="9999-12-31"
          :disabled="unavailable" @input="error='';time=''"/>
        <input v-if="showDeadline" ref="timeInput" type="time" aria-label="网页待办截止时间" v-model="time" @input="error=''" :disabled="!date || unavailable"/>
        <button type="button" :disabled="unavailable" @click="reviewAI"><UiIcon name="sparkles" :size="14"/>AI 提取</button>
      </div>
      <p v-if="length>2000 || (page && !validTitle)" role="alert" class="problem">{{ length>2000 ? '链接超过 2000 字，请精简后再添加。' : '请填写标题，标题和链接合计最多 2000 字。' }}</p>
      <div class="actions">
        <button v-if="canUseChrome" type="button" :disabled="unavailable" @click="phase='chrome';error='';guard()">从 Chrome 读取</button>
        <button type="button" :disabled="disabled || locked || length>2000" @click="add(true)">仅添加链接</button>
        <button v-if="page" type="button" class="primary" :disabled="unavailable || !validTitle" @click="add()">添加待办</button>
        <button v-else type="button" class="primary" :disabled="unavailable" @click="read('public')">读取网页</button>
      </div>
    </template>
    <p v-if="waiting" role="status">{{ waiting }}</p>
    <p v-if="error" class="problem" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.link-card { outline:none; flex:none; display:grid; grid-template-columns:minmax(0,1fr); gap:8px; padding:10px 4px 4px;
  border-top:1px solid var(--line); font-size:13px; overflow-wrap:anywhere; }
header,.actions,.summary,.deadline { display:flex; gap:7px; align-items:center; }
header button,.deadline button { color:var(--brand-ink); }
.origin,.summary>div { min-width:0; flex:1; }
.origin { display:grid; gap:2px; }
.origin strong { font-size:13px; font-weight:550; line-height:1.35; word-break:break-all; text-wrap:balance; }
.details { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:12px; }
p { line-height:1.4; margin:0; color:var(--muted); }
.problem { color:var(--danger); }
.source { font-size:12px; color:var(--muted); }
button { flex:none; padding:5px 8px; min-height:30px; font-size:inherit; }
header button,.permission button { min-height:26px; padding-block:2px; }
.permission button { color:var(--brand-ink); background:var(--soft); }
.actions { justify-content:flex-end; flex-wrap:wrap; padding-top:8px; border-top:1px solid var(--line); }
.actions button:not(.primary) { border:1px solid var(--line); }
.actions button:not(.primary,:hover) { background:var(--subtle); }
.actions button:first-child:not(.primary) { margin-right:auto; }
.summary { align-items:start; }
.summary img { object-fit:cover; border-radius:var(--radius-field); }
.summary input { width:100%; padding:5px 7px; margin-bottom:4px; font-size:14px; font-weight:550;
  border:1px solid var(--outline); background:var(--field); }
.description { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
textarea,.deadline input { min-width:0; font:inherit; color:var(--text); border:1px solid var(--outline); background:var(--field); padding:4px; }
textarea { resize:none; }
.deadline button { display:flex; align-items:center; gap:4px; }
.optional-date { margin-right:auto; }
.deadline input { flex:1; height:30px; }
.deadline input[type="date"] { flex:1.4; }
@media(max-width:480px) {
  .link-card { padding-top:8px; font-size:12px; gap:6px; }
  .actions,.deadline { gap:6px; }
  .deadline button:not(.optional-date) svg { display:none; }
  button { padding-inline:5px; }
  .summary img { width:42px; height:42px; }
}
</style>
