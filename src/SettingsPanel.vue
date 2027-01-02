<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import ReminderSettings from "./ReminderSettings.vue";
import UpdatePanel from "./UpdatePanel.vue";
import SettingsAiProviders from "./SettingsAiProviders.vue";
import SettingsShortcut from "./SettingsShortcut.vue";
import WindowShortcut from "./WindowShortcut.vue";
import WindowIdleSettings from "./WindowIdleSettings.vue";
import type { ShortcutStatus } from "./shortcut";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";
import type { UpdateStatus } from "./update";
import { desktop, type WindowMaterial } from "./desktop";
import { focusLabels, focusModes, snapCorners, type PreferencesState, type Theme, type Surface, type ViewMode } from "./preferences";

const props = defineProps<{
  preferences: PreferencesState;
  updateStatus: UpdateStatus | null;
  installationBlocked: boolean;
  hasDraft: boolean;
  backupBusy?: boolean;
  initialTab?: "display" | "ai" | "about" | "backup";
  nativeMaterial: WindowMaterial;
  cycleStatus: ShortcutStatus | null;
}>();
const emit = defineEmits<{
  close: [mode?: ViewMode];
  saved: [preferences: PreferencesState];
  cycleSaved: [status: ShortcutStatus];
  retryCycle: [];
  preview: [theme: Theme, surface: Surface];
  drag: [event: PointerEvent];
  update: [status: UpdateStatus];
  backup: [kind: "export" | "pick" | "snapshots", trigger: HTMLElement];
}>();
const display = ref({ ...props.preferences.display });
const launch = ref(props.preferences.launchAtLogin);
const tab = ref<"display" | "ai" | "reminder" | "about">(
  props.initialTab === "backup" ? "about" : props.initialTab ?? "display",
);
const about = ref<InstanceType<typeof UpdatePanel>>();
const windowGroup = ref<HTMLElement>();
const scroll = ref<HTMLElement>();
const shortcutCard = ref<HTMLElement>();
const atShortcut = ref(false);
const { scrolling, onScroll } = useScrollActivity();

function updateFooter() {
  const area = scroll.value;
  const card = shortcutCard.value;
  if (!area || !card || tab.value !== "display") return;
  const bounds = area.getBoundingClientRect();
  const top = card.getBoundingClientRect().top;
  atShortcut.value = top < bounds.top + bounds.height / 2;
}
// The active save action follows the visible group even when the native window resizes.
const resize = new ResizeObserver(updateFooter);
onMounted(() => {
  if (scroll.value) resize.observe(scroll.value);
  if (props.initialTab === "backup") about.value?.focusBackup();
});
onBeforeUnmount(() => resize.disconnect());

function jumpGroup() {
  const target = atShortcut.value ? windowGroup.value : shortcutCard.value;
  if (!target) return;
  target.scrollIntoView({ block: "start" });
  target.querySelector<HTMLElement>("button:enabled, input:enabled")?.focus({ preventScroll: true });
}

const confirmClose = ref<HTMLDialogElement>();
const busy = ref(false);
const installPending = ref(false);
const issue = ref("");
// Mounting the provider editor checks the keychain. Keep it mounted after first use to preserve drafts.
const aiOpened = ref(tab.value === "ai");
const aiState = ref({ dirty: false, busy: false });
const reminderOpened = ref(false);
const reminderState = ref({ dirty: false, busy: false });
const shortcutState = ref({ dirty: false, busy: false });
const displayDirty = computed(() => JSON.stringify(display.value) !== JSON.stringify(props.preferences.display)
  || launch.value !== props.preferences.launchAtLogin);
const otherDirty = computed(() => aiState.value.dirty || reminderState.value.dirty || shortcutState.value.dirty);
const dirtySettings = computed(() => displayDirty.value || otherDirty.value);
const modeBlocked = computed(() => props.hasDraft && display.value.mode !== "full"
  && display.value.mode !== props.preferences.display.mode);
const navigationBlocked = computed(() => busy.value || aiState.value.busy || reminderState.value.busy || shortcutState.value.busy
  || installPending.value || props.updateStatus?.phase === "installing");

const windows = computed(() => props.nativeMaterial === "mica" || navigator.platform.startsWith("Win"));
const modes = computed(() => [
  { id: "full", label: "完整清单", icon: "list", hint: "全部待办" },
  { id: "compact", label: "悬浮窗", icon: "window", hint: "精简置顶" },
  { id: "edge", label: "边角贴条", icon: "snap", hint: "单项置顶" },
  ...(windows.value ? [{ id: "menu", label: "仅托盘", icon: "tray", hint: "按需打开" }] as const : []),
] as const);
const saveLabel = computed(() => {
  if (busy.value) return "正在保存…";
  if (display.value.mode === props.preferences.display.mode || modeBlocked.value) return "保存窗口设置";
  if (display.value.mode === "menu") return "保存并隐藏主窗";
  const target = modes.value.find(item => item.id === display.value.mode);
  return target ? "保存并切换到" + target.label : "保存窗口设置";
});
const snapOptions = (Object.keys(snapCorners) as (keyof typeof snapCorners)[]).map(value => ({
  value, label: snapCorners[value], icon: value,
}));
const themes = [
  { id: "system", label: "跟随系统", icon: "monitor" },
  { id: "light", label: "浅色", icon: "sun" },
  { id: "dark", label: "深色", icon: "moon" },
] as const;
const surfaces = { system: "系统材质", dense: "低透明度", opaque: "不透明" } as const;
const materialName = computed(() => ({
  liquidGlass: "macOS Liquid Glass", vibrancy: "macOS 毛玻璃", mica: "Windows Mica", opaque: "系统使用不透明材质",
}[props.nativeMaterial]));

watch(tab, () => {
  atShortcut.value = false;
  scroll.value?.scrollTo(0, 0);
}, { flush: "post" });
watch([() => display.value.theme, () => display.value.surface], ([theme, surface]) => emit("preview", theme, surface));

let closeTarget: ViewMode | undefined;
function requestClose(mode?: ViewMode) {
  if (navigationBlocked.value) return;
  closeTarget = mode;
  if (dirtySettings.value) confirmClose.value?.showModal();
  else emit("close", mode);
}
defineExpose({ requestClose, navigationBlocked });

function escapeSettings(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
    || document.querySelector("dialog[open], .anchored-popover")) return;
  event.preventDefault();
  requestClose();
}
onMounted(() => window.addEventListener("keydown", escapeSettings));
onBeforeUnmount(() => window.removeEventListener("keydown", escapeSettings));

async function saveDisplay() {
  if (navigationBlocked.value || otherDirty.value || modeBlocked.value) return;
  busy.value = true;
  issue.value = "";
  try {
    emit("saved", await desktop.savePreferences({ ...display.value }, launch.value));
    emit("close");
  } catch (error) {
    issue.value = String(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="overlay-panel settings-panel" aria-label="应用设置">
    <div class="panel-heading settings-heading" @pointerdown="emit('drag', $event)">
      <h2>设置</h2>
      <button v-if="tab==='display'" class="jump-group" :disabled="navigationBlocked" type="button" @click="jumpGroup">
        <UiIcon :name="atShortcut ? 'window' : 'keyboard'" :size="16" />
        {{ atShortcut ? "窗口设置" : "快捷键" }}
      </button>
      <button type="button" aria-label="关闭" title="关闭设置 (Esc)" :disabled="navigationBlocked" @click="requestClose()"><UiIcon name="x" /></button>
    </div>
    <nav class="panel-tabs" aria-label="设置类别">
      <button :aria-pressed="tab==='display'" :disabled="navigationBlocked" @click="tab='display'"><UiIcon name="monitor" :size="15" />外观与窗口</button>
      <button :aria-pressed="tab==='ai'" :disabled="navigationBlocked" @click="aiOpened=true; tab='ai'"><UiIcon name="sparkles" :size="15" />AI 助手</button>
      <button :aria-pressed="tab==='reminder'" :disabled="navigationBlocked" @click="reminderOpened=true; tab='reminder'"><UiIcon name="bell" :size="15" />提醒</button>
      <button :aria-pressed="tab==='about'" :disabled="navigationBlocked" @click="tab='about'"><UiIcon name="info" :size="15" />关于</button>
    </nav>
    <div ref="scroll" class="panel-scroll inset-scroll" tabindex="0" @scroll="updateFooter(); onScroll()" :class="{ 'display-scroll': tab==='display', scrolling }">
      <div v-show="tab==='display'" class="display-sections" :inert="busy">
        <div ref="windowGroup" class="window-group">
          <section class="setting-card">
            <div class="mode-heading">
              <h3>窗口模式</h3>
              <WindowShortcut :status="cycleStatus" :windows="windows" :blocked="navigationBlocked"
                @busy="busy=$event" @saved="emit('cycleSaved',$event)" @retry="emit('retryCycle')" />
            </div>
            <div class="mode-grid" :class="{ windows }" role="group" aria-label="显示方式">
              <button v-for="mode in modes" :key="mode.id" type="button" :aria-pressed="display.mode===mode.id"
                :aria-label="mode.label+' '+mode.hint" :title="mode.hint" @click="display.mode=mode.id">
                <UiIcon :name="mode.icon" :size="21" />{{ mode.label }}
                <UiIcon v-if="display.mode===mode.id" class="mode-check" name="check" :size="14" />
              </button>
            </div>
          </section>
          <section class="setting-card">
            <h3 class="sr-only">悬浮窗显示</h3>
            <div class="focus-header">
              <WindowIdleSettings v-model="display" />
              <span v-if="display.mode==='edge'" class="muted">贴条固定显示 1 项</span>
              <div v-else class="segments count" role="group" aria-label="悬浮窗事项数量">
                <button v-for="count in [1,2,3]" :key="count" :aria-pressed="display.count===count"
                  @click="display.count=count">{{ count }} 项</button>
              </div>
            </div>
            <div class="focus-modes" role="group" aria-label="悬浮窗显示">
              <button v-for="mode in focusModes" :key="mode" :aria-pressed="display.focus===mode"
                @click="display.focus=mode">
                <UiIcon v-if="mode==='upcoming' || mode==='highlights'" :name="mode==='upcoming' ? 'timer' : 'star'" :size="15" />
                {{ focusLabels[mode] }}
              </button>
            </div>
            <div class="setting-row snap-row" title="进入悬浮窗或贴条、拖动松手时按所选位置吸附">
              <label for="auto-snap"><UiIcon name="magnet" />自动吸附</label>
              <UiSelect v-if="display.snapEdge" v-model="display.snapCorner" label="吸附位置" :options="snapOptions" />
              <input id="auto-snap" class="switch" type="checkbox" v-model="display.snapEdge">
            </div>
            <label class="setting-row checklabel" title="悬停或键盘聚焦时暂停">
              <UiIcon name="scroll" /><span>长标题自动滚动</span>
              <input class="switch" type="checkbox" v-model="display.marqueeTitles" aria-label="悬浮窗长标题自动缓慢滚动">
            </label>
          </section>
        </div>
        <section class="setting-card appearance-card">
          <div>
            <h3><UiIcon name="monitor" />主题</h3>
            <div class="segments themes" role="group" aria-label="主题">
              <button v-for="theme in themes" :key="theme.id" :aria-pressed="display.theme===theme.id"
                @click="display.theme=theme.id"><UiIcon :name="theme.icon" :size="16" />{{ theme.label }}</button>
            </div>
          </div>
          <div>
            <h3><UiIcon name="layers" />窗口材质</h3>
            <div class="segments" role="group" aria-label="窗口材质">
              <button v-for="(label, surface) in surfaces" :key="surface" :aria-pressed="display.surface===surface"
                @click="display.surface=surface">{{ label }}</button>
            </div>
            <p class="material-note muted">{{ materialName }} · 系统减少透明度时使用实色</p>
          </div>
          <label v-if="!windows" class="setting-row checklabel">
            <UiIcon name="tray" /><span>仅在菜单栏显示<small>隐藏 Dock 图标，窗口照常打开</small></span>
            <input class="switch" type="checkbox" aria-label="仅在菜单栏显示" v-model="display.hideDock">
          </label>
          <label class="setting-row checklabel">
            <UiIcon name="power" /><span>开机自动启动<small v-if="launch===null">无法读取开机启动状态</small></span>
            <input class="switch" type="checkbox" aria-label="开机自动启动" :checked="launch===true" :disabled="launch===null"
              @change="launch=($event.target as HTMLInputElement).checked">
          </label>
        </section>
        <section ref="shortcutCard" class="setting-card shortcut-card">
          <h3>快捷录入</h3>
          <SettingsShortcut @state="shortcutState=$event" />
        </section>
      </div>
      <SettingsAiProviders v-if="aiOpened" v-show="tab==='ai'" @state="aiState=$event" />
      <ReminderSettings v-if="reminderOpened" v-show="tab==='reminder'" @state="reminderState=$event" />
      <UpdatePanel v-if="tab==='about'" ref="about" :status="updateStatus" :backup-busy="backupBusy"
        :installation-blocked="installationBlocked||dirtySettings||navigationBlocked"
        @changed="emit('update',$event)" @install-pending="installPending=$event"
        @backup="(kind, trigger) => emit('backup', kind, trigger)" />
    </div>
    <div v-show="tab==='ai'" id="ai-actions" class="ai-actions"></div>
    <div v-show="tab==='display'" class="settings-footer">
      <div id="shortcut-actions" v-show="atShortcut"></div>
      <div v-show="!atShortcut" class="window-actions">
        <p v-if="modeBlocked" role="alert" class="panel-error">请先返回清单保存或取消待办草稿，再切换窗口。</p>
        <p v-if="issue" role="alert" class="panel-error">{{ issue }}</p>
        <button class="primary" type="button" :aria-label="otherDirty ? '保存窗口设置' : undefined" :aria-describedby="otherDirty ? 'window-save-blocked' : undefined"
          :disabled="navigationBlocked||otherDirty||modeBlocked" @click="saveDisplay">
          <span v-if="otherDirty" id="window-save-blocked">请先保存或还原{{ aiState.dirty ? ' AI 设置' : reminderState.dirty ? '提醒动效' : '快捷键设置' }}</span>
          <template v-else>{{ saveLabel }}</template>
        </button>
      </div>
    </div>
    <dialog ref="confirmClose" class="settings-close" aria-labelledby="discard-title" aria-describedby="discard-note">
      <UiIcon name="alert" :size="34" />
      <h3 id="discard-title">尚有未保存的修改</h3>
      <p id="discard-note">退出设置将放弃当前更改。</p>
      <div>
        <button class="primary" autofocus @click="confirmClose?.close()">继续编辑</button>
        <button :disabled="navigationBlocked" @click="emit('close', closeTarget)">放弃并关闭</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.settings-panel { gap: 8px; }
.settings-heading { flex: none; }
.settings-heading h2 { font-size: 17px; font-weight: 650; margin-right: auto; }
.settings-heading button {
  align-items: center; justify-content: center; display: flex; min-width: 29px; min-height: 29px;
  padding: 0; border-radius: 9px; color: var(--muted);
}
.settings-heading .jump-group { gap: 5px; padding: 0 7px; font-size: 12px; font-weight: 550; color: var(--brand-ink); }
.panel-tabs {
  display: grid; grid-template-columns: 1.72fr 1.3fr 1fr 1fr; gap: 2px;
  border-bottom: 1px solid var(--hairline); padding-bottom: 5px;
}
.panel-tabs button {
  display: flex; gap: 4px; justify-content: center; align-items: center; color: var(--muted);
  border-radius: 9px; font-size: 13px; line-height: 1.2; font-weight: 500; min-height: 31px;
  padding: 4px 0; white-space: nowrap;
}
.panel-tabs button[aria-pressed="true"] {
  background-color: var(--brand-soft); color: var(--brand-ink); font-weight: 650;
}
.themes button:first-child { flex-grow: 1.25; }
.settings-panel .panel-scroll { flex: 1; }
.ai-actions { display: grid; gap: 6px; flex: none; font-size: 13px; padding: 7px 4px 0; border-top: 1px solid var(--line); }
.settings-panel .panel-scroll:focus-visible { outline-offset: 1px; }
@media (forced-colors: none) and (prefers-contrast: no-preference) {
  .settings-panel {
    margin-inline-end: calc(-1 * var(--scroll-gutter));
    padding-inline-end: var(--scroll-gutter);
  }
}
.settings-panel .display-scroll {
  padding: 0 4px; scroll-padding-block: 0; scroll-snap-type: y mandatory;
  overscroll-behavior: contain;
}
.display-sections { flex: none; height: 100%; }
.window-group, .appearance-card, .shortcut-card {
  min-height: 100%; scroll-snap-align: start; scroll-snap-stop: always; padding-block: 5px 4px;
}
.appearance-card { display: flex; flex-direction: column; gap: 16px; justify-content: space-evenly; }
.setting-card { min-width: 0; }
.window-group .setting-card + .setting-card {
  margin-top: 14px; border-top: 1px solid var(--hairline); padding-top: 11px;
}
.setting-card h3 {
  display: flex; align-items: center; gap: 8px; font-size: 14px; line-height: 1.4;
  font-weight: 620; margin: 0 0 8px;
}
.setting-card h3 svg { color: var(--brand-ink); }
.mode-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
.setting-card .mode-heading h3 { margin: 0; }
.mode-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 6px; }
.mode-grid.windows { grid-template-columns: repeat(4,minmax(0,1fr)); }
.setting-card .mode-grid button {
  position: relative; display: grid; justify-items: center; align-content: center; gap: 5px;
  min-height: 63px; padding: 5px 1px; white-space: nowrap; border-radius: 11px;
  border: 1px solid transparent; background: transparent; color: var(--muted); font-size: 13px; font-weight: 500;
}
.setting-card .mode-grid button[aria-pressed="false"]:hover:enabled {
  background: var(--option-hover); color: var(--text);
}
.setting-card .mode-grid button[aria-pressed="true"],
.setting-card .focus-modes button[aria-pressed="true"] {
  color: var(--brand-ink); background: var(--brand-soft);
  border-color: var(--selection-border); font-weight: 600; box-shadow: var(--control-shadow);
}
.mode-check { position: absolute; top: 3px; right: 3px; stroke-width: 2.5; }
.focus-header { display: flex; align-items: center; justify-content: space-between; min-height: 34px; margin-bottom: 8px; }
.focus-header .count { width: 52%; }
.focus-header .count button { padding-inline: 1px; font-variant-numeric: tabular-nums; }
.setting-card .focus-modes {
  display: grid; gap: 5px; grid-template-columns: repeat(6, minmax(0, 1fr)); margin-bottom: 10px;
}
.setting-card .focus-modes button {
  display: flex; grid-column: span 2; align-items: center; justify-content: center; gap: 5px;
  border-radius: 9px; padding: 4px 2px; min-height: 32px; font-size: 13px; font-weight: 500;
  color: var(--muted); background: var(--field); border: 1px solid var(--hairline);
}
.setting-card .focus-modes button:nth-child(-n+2) { grid-column: span 3; }
.setting-card .focus-modes button[aria-pressed="false"]:enabled:hover { color: var(--text); background: var(--hover); }
.setting-card .setting-row {
  display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 5px 2px;
  font-size: 14px; font-weight: 450; border-top: 1px solid var(--hairline);
}
.setting-row > span { flex: 1; }
.snap-row label { display: flex; align-items: center; gap: 10px; flex: 1; cursor: pointer; }
.snap-row > button { width: 118px; min-width: 0; font-size: 13px; min-height: 26px; padding: 2px 6px; }
.setting-row svg { color: var(--muted); }
.setting-row small { display: block; color: var(--muted); font-weight: 400; }
.setting-card .segments button { font-size: 13px; border-radius: 9px; }
.appearance-card .segments button { min-height: 34px; }
.material-note { padding: 7px 2px 0; font-size: 12px; text-wrap: pretty; }
.settings-footer {
  flex: none; padding: 8px 4px 0; border-top: 1px solid var(--hairline);
}
.window-actions { display: grid; gap: 6px; }
.settings-footer p { margin: 0; max-height: 22vh; overflow: auto; font-size: 12px; line-height: 1.5; }
.settings-footer button { min-height: 38px; border-radius: 10px; font-size: 14px; }
.shortcut-card { display: flex; flex-direction: column; }
.settings-close {
  width: min(276px,90%); padding: 21px 16px 16px; border: 1px solid var(--outline); border-radius: 18px;
  color: var(--text); background: var(--surface); box-shadow: var(--shadow); text-align: center;
}
.settings-close::backdrop { background: rgb(10 22 35 / .28); }
.settings-close svg { color: var(--warning); }
.settings-close h3 { margin: 11px 0 7px; font-size: 17px; }
.settings-close p { margin: 0 0 22px; font-size: 13px; color: var(--muted); }
.settings-close div { display: flex; gap: 8px; }
.settings-close button { flex: 1; min-height: 36px; font-size: 13px; }
.settings-close button:not(.primary) { background: var(--subtle); border: 1px solid var(--outline); }
.settings-close button:not(.primary):enabled:hover { background: var(--hover); }
@media (max-height: 500px) {
  .window-group .setting-card + .setting-card { margin-top: 9px; padding-top: 8px; }
  .setting-card h3 { margin-bottom: 5px; }
  .focus-header { margin-bottom: 6px; }
  .setting-card .mode-grid button { min-height: 55px; }
  .setting-card .focus-modes { margin-bottom: 6px; }
  .setting-card .focus-modes button { min-height: 29px; }
  .setting-card .setting-row { min-height: 37px; }
}
@media (max-height: 439px), (min-height: 640px) {
  .settings-panel .display-scroll { scroll-snap-type: y proximity; }
  .setting-card, .window-group { scroll-snap-stop: normal; }
  .window-group, .appearance-card { min-height: auto; padding-bottom: 16px; }
  .appearance-card, .shortcut-card { border-top: 1px solid var(--hairline); padding-top: 12px; }
}
@media (max-width: 340px) {
  .setting-card .mode-grid button { font-size: 12px; }
  .settings-panel .segments button, .panel-tabs button { font-size: 12.5px; gap: 3px; }
}
@media (forced-colors: active) {
  .setting-card :is(.mode-grid, .focus-modes) button[aria-pressed="true"],
  .panel-tabs button[aria-pressed="true"] { outline: 1px solid Highlight; }
}
</style>
