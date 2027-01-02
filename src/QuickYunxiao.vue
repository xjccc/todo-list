<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import YunxiaoBrowser from "./YunxiaoBrowser.vue";
import { browserNames, refreshBrowser, useYunxiaoBrowser, selectedKey } from "./yunxiaoBrowser";
import { localDay } from "./tasks";
import { useChromeAccess } from "./useChromeAccess";
import { useActivationGuard } from "./useActivationGuard";
import { previewBug, yunxiaoType, type BugPreview, type BugVia, type WindowPrompt } from "./yunxiao";

const props = defineProps<{ url: string; day: string; disabled: boolean; canUseChrome: boolean; inline?: boolean }>();
const itemType = computed(() => yunxiaoType(props.url));
const via = defineModel<BugVia>("via", { required: true });
const emit = defineEmits<{ read: []; plain: []; connect: []; start: [url: string, token: string, day: string, source?: string] }>();
const selection = useYunxiaoBrowser();
const browser = computed(() => selectedKey(selection.value));
const browserLabel = computed(() => browser.value === "chrome" ? "Chrome" : browser.value ? browserNames[browser.value] : "浏览器");
const preview = shallowRef<BugPreview>();
const windows = shallowRef<WindowPrompt>();
const linkingPaste = ref(false);
const selected = ref(-1);
const retainLink = ref(false);
const multipleInstances = computed(() => windows.value?.windows.some(win => win.instance !== 1));
const choosingTab = computed(() => windows.value?.windows[0].tabIndex !== undefined);
const soleMatch = computed(() => windows.value?.partial && windows.value.windows.length === 1
  ? windows.value.windows[0] : undefined);
const choiceTitle = computed(() => {
  if (windows.value?.partial) return "请选择一个已匹配的标签";
  return choosingTab.value ? `多个标签打开了同一${itemType.value}，请选择一个` : "多个窗口已打开云效，请选择一个";
});
const panel = ref<HTMLElement>();
const reading = ref(false);
const error = ref("");
const browserChanged = "云效浏览器已变更，请重新读取。";
const needsConnection = computed(() => via.value === "api" && error.value === "YUNXIAO_NOT_CONFIGURED");
const { locked, guard } = useActivationGuard();
const { checking, access, denied, checkAccess, openSettings, resetAccess } = useChromeAccess(guard);
const unavailable = computed(() => props.disabled || checking.value || reading.value || locked.value);
let generation = 0;
let readTimer: number | undefined;

function choiceLabel(win: WindowPrompt["windows"][number]) {
  const instance = multipleInstances.value ? `实例 ${win.instance} · ` : "";
  const name = `${instance}窗口 ${win.position}`;
  if (win.tabIndex !== undefined) {
    return `${name} · 标签 ${win.tabIndex}/${win.tabs}${win.active ? " · 当前" : ""}`;
  }
  return `${name} · ${win.tabs} 个标签${win.project ? " · 同项目" : ""}${win.active ? " · 当前页是云效" : ""}`;
}

function discard() {
  resetAccess();
  window.clearTimeout(readTimer);
  generation++;
  reading.value = false;
  windows.value = undefined;
  selected.value = -1;
  preview.value = undefined;
  linkingPaste.value = false;
  error.value = "";
}
function visible() {
  return document.visibilityState !== "hidden" && document.hasFocus();
}
function switchVia(next: BugVia) {
  if (next === via.value || unavailable.value) return;
  discard();
  retainLink.value = false;
  via.value = next;
}
function blur() {
  // Chrome may open the requested tab. The parent keys this component by URL.
  if (via.value !== "chrome") discard();
}
function focus() {
  if (preview.value && via.value === "chrome") guard();
}
function visibilityChanged() {
  if (visible()) focus();
  else blur();
}
// Recheck at action boundaries too: another WebView's storage event may still be queued.
function currentBrowser() {
  const expected = selection.value;
  return expected !== null && refreshBrowser() === expected;
}
function readPaste(url: string, pastedBrowser: string | null) {
  if (url !== props.url || !visible() || !props.canUseChrome || via.value !== "chrome"
      || !pastedBrowser || pastedBrowser !== selection.value || windows.value) return;
  void read(undefined, true);
}
async function read(event?: MouseEvent, fromPaste = false) {
  if (unavailable.value || (!fromPaste && preview.value?.token) || (event && event.detail > 1)) return;
  if (props.inline && !fromPaste) return;
  if (fromPaste && event && (!event.isTrusted || !visible())) return;
  if (via.value === "chrome" && !currentBrowser()) return;
  const prompt = windows.value;
  const index = soleMatch.value ? 0 : selected.value;
  // Partial scans require an explicit primary click, even for one verified match.
  if (prompt && (!event?.isTrusted || !visible() || !prompt.windows[index]
      || (prompt.partial && (event.button !== 0 || event.detail !== 1)))) return;
  const choice = prompt ? { requestId: prompt.requestId, index, existingTab: choosingTab.value } : undefined;
  // On macOS the first click can reach a visible window before WebKit
  // reports focus. Only an explicit Chrome preview click gets this exception.
  const firstClick = props.canUseChrome && via.value === "chrome"
    && event?.isTrusted && event.button === 0 && event.detail === 1;
  if (document.visibilityState !== "visible") return;
  if (!document.hasFocus() && !firstClick) {
    if (event?.isTrusted) error.value = "请点快速录入的输入框，再按回车读取。";
    return;
  }
  const link = prompt ? linkingPaste.value : fromPaste;
  discard();
  linkingPaste.value = link;
  emit("read");
  const current = ++generation;
  reading.value = true;
  if (via.value === "chrome") {
    // Give the native 25-second deadline time to return its specific error.
    readTimer = window.setTimeout(() => {
      if (current !== generation) return;
      discard();
      retainLink.value = true;
      error.value = `读取云效${itemType.value}超时，未自动重试。请检查 ${browserLabel.value} 页面和系统自动化授权。`;
      guard();
    }, 30_000);
  }
  try {
    const flow = !link ? "manual" : props.inline ? "mainPaste" : "quickPaste";
    const value = await previewBug(props.url, via.value, browser.value, choice, flow);
    if (current !== generation || (via.value === "chrome" ? !currentBrowser() : !visible())) return;
    if ("windows" in value) {
      windows.value = value;
      retainLink.value = true;
    } else if (link && !value.blocked) {
      if (props.disabled || props.day !== localDay()) throw "日期或输入状态已变化，本次未联动。";
      retainLink.value = false;
      const source = `${browserLabel.value} · 云效${itemType.value} ${value.number} · ${value.opened ? "本次新开标签" : "已复用原标签"}`;
      const scope = value.pasteWorklog ? "首次完成时登记工时，请保留原标签"
        : value.effortMinutes == null ? "未读到工时合计，本次不登记工时" : "不登记工时";
      emit("start", props.url, value.token, props.day, source + "。已建待办，状态和日期等待同步，" + scope + "。");
    } else {
      preview.value = value;
      retainLink.value = false;
    }
  } catch (reason) {
    if (current !== generation) return;
    retainLink.value = via.value === "chrome";
    error.value = typeof reason === "string" ? reason : "读取失败，请检查访问权限。";
  } finally {
    if (current === generation) {
      window.clearTimeout(readTimer);
      reading.value = false;
      guard();
    }
  }
}
function confirm(event: MouseEvent) {
  if (event.detail > 1 || unavailable.value || !preview.value?.token || preview.value.blocked || !visible()) return;
  if (via.value === "chrome" && !currentBrowser()) return;
  if (props.day !== localDay()) {
    discard();
    error.value = "日期已变化，请重新读取。";
    return;
  }
  const { token } = preview.value;
  discard();
  guard();
  emit("start", props.url, token, props.day);
}
watch(selection, () => {
  if (via.value !== "chrome") return;
  // Switching back to the original browser cannot restore a discarded read.
  const needsReread = reading.value || windows.value || preview.value || checking.value || error.value === browserChanged;
  discard();
  if (needsReread) {
    retainLink.value = true;
    error.value = browserChanged;
    guard();
  }
}, { flush: "sync" });
watch(() => props.day, discard);
onMounted(() => {
  window.addEventListener("blur", blur);
  window.addEventListener("focus", focus);
  document.addEventListener("visibilitychange", visibilityChanged);
});
onBeforeUnmount(() => {
  discard();
  window.removeEventListener("blur", blur);
  window.removeEventListener("focus", focus);
  document.removeEventListener("visibilitychange", visibilityChanged);
});
defineExpose({ read, readPaste, reading, access, discard, retainLink, choosingWindow: computed(() => !!windows.value),
  hasPreview: computed(() => !!preview.value), error });
</script>

<template>
  <section ref="panel" tabindex="-1" :aria-label="'云效' + itemType" class="bug" :class="{ inline }" @pointerdown.capture="locked && guard()">
    <header v-if="canUseChrome && !inline">
      <strong>云效{{ itemType }}</strong>
      <button v-if="via==='chrome' && !preview && !windows" type="button" data-chrome-check class="check-access" :disabled="unavailable || !browser"
        @click="panel?.focus({ preventScroll: true }); error=''; browser && currentBrowser() && checkAccess(browser)">检测权限</button>
      <YunxiaoBrowser v-if="via==='chrome' && (preview || windows)" :disabled="unavailable" compact/>
      <div class="segments" role="group" aria-label="云效访问方式">
        <button type="button" :aria-pressed="via==='chrome'" :disabled="unavailable" @click="switchVia('chrome')">{{ browser === 'chrome' ? 'Chrome' : '浏览器' }}</button>
        <button type="button" :aria-pressed="via==='api'" :disabled="unavailable" @click="switchVia('api')">API</button>
      </div>
    </header>
    <div v-if="canUseChrome && via==='chrome' && (inline || (!preview && !windows))" class="browser-row">
      <YunxiaoBrowser :disabled="unavailable"/>
      <button v-if="!inline && !reading" type="button" class="settings"
        :disabled="unavailable || !browser" @click="error=''; browser && currentBrowser() && openSettings(browser)">打开自动化设置</button>
    </div>
    <div v-if="preview" class="bug-heading">
      <h3><span>{{ preview.number }}</span> {{ preview.title }}</h3>
      <small v-if="preview.opened !== undefined">{{ preview.opened ? "本次新开标签" : "已复用原标签" }}</small>
    </div>
    <template v-if="preview?.blocked">
      <p v-if="inline">当前状态「{{ preview.status }}」</p>
      <p v-else>当前状态「{{ preview.status }}」<template v-if="preview.effortMinutes != null">，实际工时 {{ preview.effortMinutes }} 分钟</template>。</p>
      <div v-if="!inline" class="dates">
        <p>计划开始时间　{{ preview.plannedStart || "以云效页面为准" }}</p>
        <p>计划完成时间　{{ preview.plannedFinish || "以云效页面为准" }}</p>
      </div>
      <p role="alert" class="read-error">仅可预览。{{ preview.blocked }}</p>
    </template>
    <template v-else-if="preview">
      <p>
        <template v-if="preview.status === preview.startStatus">加入后保持「{{ preview.status }}」</template>
        <template v-else>加入后从「{{ preview.status }}」改为「{{ preview.startStatus }}」</template>，首次勾选完成后改为「{{ preview.doneStatus }}」。
      </p>
      <div class="dates">
        <p>计划开始时间　{{ preview.plannedStart ? preview.plannedStart + "（保留）" : "未设置 → 待办创建日 " + day }}</p>
        <p>计划完成时间　{{ preview.plannedFinish || "未设置" }} → 首次勾选完成日</p>
      </div>
      <p>
        <template v-if="preview.effortMinutes != null">实际工时 {{ preview.effortMinutes }} 分钟。</template>
        手动授权后，工时从待办创建计至首次勾选完成，包含夜间，按分钟向上取整。
        <span v-if="via==='chrome' && preview.effortMinutes == null" class="overwrite">若完成时仍无工时合计，只更新日期和状态，不登记工时。</span>
        <template v-else>登记在首次完成日。</template>
      </p>
    </template>
    <template v-else-if="windows">
      <strong v-if="windows.partial" role="status" class="overwrite">部分 {{ browserLabel }} 窗口无法核对</strong>
      <template v-if="linkingPaste">
        <span>{{ choiceTitle }}</span>
        <div class="targets" role="group" :aria-label="choiceTitle">
          <button v-for="(win, index) in windows.windows" :key="index" type="button" :disabled="unavailable"
            @click="selected=index; read($event, true)">{{ choiceLabel(win) }}</button>
        </div>
      </template>
      <div v-else-if="soleMatch">{{ choiceLabel(soleMatch) }}</div>
      <template v-else>
        <label for="yunxiao-window">{{ choiceTitle }}</label>
        <select id="yunxiao-window" v-model="selected" :disabled="unavailable">
          <option disabled :value="-1">{{ choosingTab ? "选择已有标签" : `选择 ${browserLabel} 窗口` }}</option>
          <option v-for="(win, index) in windows.windows" :key="index" :value="index">
            {{ choiceLabel(win) }}
          </option>
        </select>
      </template>
      <p v-if="windows.partial">只读已匹配的标签，不会新开页面或更新云效。</p>
      <p v-else-if="choosingTab">只预览所选标签，不会新开页面或更新云效。</p>
      <p v-else-if="linkingPaste">选定后将在后台读取{{ itemType }}，创建待办并同步状态和日期。工时按粘贴设置处理。</p>
      <p v-else>将在所选窗口后台打开{{ itemType }}详情。</p>
    </template>
    <template v-else-if="needsConnection">
      <p class="read-error" role="alert">云效 API 尚未连接。请填写组织 ID 和个人访问令牌。<br><small>{{ error }}</small></p>
      <p>链接将保留，保存连接后请重新唤起快速录入并读取。</p>
    </template>
    <template v-else-if="via==='chrome' && access">
      <p :role="denied ? 'alert' : 'status'" :class="{ 'read-error': denied }">{{ access }}</p>
      <p v-if="!checking && !denied">{{ browserLabel }} 菜单「显示 → 开发者 → 允许来自 Apple 事件的 JavaScript」。</p>
    </template>
    <p v-else-if="error" class="read-error" role="alert">{{ error }}</p>
    <p v-else-if="reading && linkingPaste" role="status">正在后台读取云效{{ itemType }}，核对后自动创建待办并同步状态和日期。工时按粘贴设置处理。</p>
    <p v-else-if="reading" role="status">正在读取云效{{ itemType }}…<template v-if="via==='chrome'">请留意系统自动化授权提示。</template></p>
    <p v-else-if="via==='chrome'" role="status">优先后台读取已打开的{{ itemType }}详情，缺少时可能新开标签。授权后才更新云效。</p>
    <p v-else role="status">回车读取云效{{ itemType }}，确认后才会更新云效。</p>
    <div v-if="windows" class="choices">
      <button type="button" :disabled="unavailable" @click="discard(); guard()">取消选择</button>
      <button v-if="!linkingPaste" type="button" class="primary" :disabled="unavailable || (!soleMatch && selected < 0)" @click="read">{{ choosingTab ? "读取所选标签" : "在所选窗口读取" }}</button>
    </div>
    <button v-else-if="inline && !reading" type="button" class="settings"
      :disabled="unavailable || !browser" @click="read($event, true)">重新读取并联动</button>
    <div v-else-if="!inline && !(reading && linkingPaste)" class="choices">
      <button type="button" :disabled="unavailable" @click="emit('plain')">仅添加普通待办</button>
      <button v-if="preview?.token" type="button" class="primary" :disabled="unavailable" @click="confirm">加入并授权本次联动</button>
      <button v-else-if="needsConnection" type="button" class="primary" :disabled="unavailable" @click="emit('connect')">去配置云效连接</button>
      <button v-else type="button" class="primary" :disabled="unavailable || (via==='chrome' && !browser)" :aria-busy="reading"
        :data-chrome-preview="via==='chrome' ? '' : undefined" @click="read">读取云效{{ itemType }}</button>
    </div>
  </section>
</template>

<style scoped>
.bug { display:grid; grid-template-columns:minmax(0,1fr); flex:none; gap:6px; padding:12px; font-size:13px; border-radius:14px; background:var(--field); overflow-wrap:anywhere; }
.bug.inline { grid-column:1/-1; padding:2px 5px; background:transparent; }
.inline h3 { font-size:13px; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; }
.bug header { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.segments { width:122px; }
.browser-row { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:6px; justify-items:start; }
.check-access,.settings { padding:4px 6px; font-size:inherit; color:var(--brand-ink); }
.check-access { margin-left:auto; }
.settings { justify-self:start; background:var(--soft); }
.targets { display:grid; gap:4px; max-height:92px; overflow:auto; }
.targets button { padding:6px; min-height:32px; text-align:left; background:var(--soft); color:var(--brand-ink); font:inherit; }
.bug select { box-sizing:border-box; width:100%; min-width:0; min-height:34px; border-radius:9px;
  color:var(--text); background-color:var(--soft); font:inherit; padding:5px 8px; text-overflow:ellipsis; }
.bug h3, .bug p { margin:0; line-height:1.5; }
.bug-heading { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:4px; }
.bug-heading small { font-size:12px; color:var(--muted); }
.bug h3 { font-size:15px; }
.bug h3 span { color:var(--brand-ink); }
.bug p { color:var(--muted); }
.dates p { color:var(--text); }
.bug .overwrite { color:var(--warning); }
.bug .read-error { color:var(--danger); }
.choices { display:flex; justify-content:flex-end; gap:8px; }
.choices button { padding:7px; min-height:34px; }
.choices button:not(.primary) { background:var(--soft); }
@media(max-width:480px) {
  .bug header { gap:4px; }
  .bug { font-size:12px; padding:10px; }
  .choices button { flex:auto; padding-inline:4px; }
}
</style>
