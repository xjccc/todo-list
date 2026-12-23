<script setup lang="ts">
import { computed, ref, watch } from "vue";
import UpdatePanel from "./UpdatePanel.vue";
import SettingsAiProviders from "./SettingsAiProviders.vue";
import SettingsShortcut from "./SettingsShortcut.vue";
import UiIcon from "./UiIcon.vue";
import type { UpdateStatus } from "./update";
import { desktop, type WindowMaterial } from "./desktop";
import { focusLabels, type PreferencesState } from "./preferences";

const props = defineProps<{
  preferences: PreferencesState;
  updateStatus: UpdateStatus | null;
  installationBlocked: boolean;
  hasDraft: boolean;
  backupBusy?: boolean;
  initialTab?: "display" | "ai" | "about";
  nativeMaterial: WindowMaterial;
}>();
const emit = defineEmits<{
  close: [];
  saved: [preferences: PreferencesState];
  update: [status: UpdateStatus];
  backup: [kind: "export" | "pick" | "snapshots", trigger: HTMLElement];
}>();
const display = ref({ ...props.preferences.display });
const launch = ref(props.preferences.launchAtLogin);
const tab = ref<"display" | "ai" | "about">(props.initialTab ?? "display");
const scroll = ref<HTMLElement>();
const confirmClose = ref<HTMLDialogElement>();
const busy = ref(false);
const installPending = ref(false);
const issue = ref("");
const aiState = ref({ dirty: false, busy: false });
const shortcutState = ref({ dirty: false, busy: false });
const displayDirty = computed(() => JSON.stringify(display.value) !== JSON.stringify(props.preferences.display)
  || launch.value !== props.preferences.launchAtLogin);
const otherDirty = computed(() => aiState.value.dirty || shortcutState.value.dirty);
const dirtySettings = computed(() => displayDirty.value || otherDirty.value);
const modeBlocked = computed(() => props.hasDraft && display.value.mode !== "full"
  && display.value.mode !== props.preferences.display.mode);
const navigationBlocked = computed(() => busy.value || aiState.value.busy || shortcutState.value.busy
  || installPending.value || props.updateStatus?.phase === "installing");

const modes = computed(() => [
  { id: "full", label: "完整清单", icon: "list", hint: "全部待办" },
  { id: "compact", label: "悬浮窗", icon: "window", hint: "精简置顶" },
  { id: "edge", label: "边角贴条", icon: "snap", hint: "单项置顶" },
  { id: "menu", label: props.nativeMaterial === "mica" || navigator.platform.startsWith("Win") ? "仅托盘" : "仅菜单栏", icon: "tray", hint: "按需打开" },
] as const);
const focusModes = ["priority", "deadline", "today"] as const;
const themes = [
  { id: "system", label: "跟随系统", icon: "monitor" },
  { id: "light", label: "浅色", icon: "sun" },
  { id: "dark", label: "深色", icon: "moon" },
] as const;
const surfaces = { system: "系统材质", dense: "低透明度", opaque: "不透明" } as const;
const materialName = computed(() => ({
  liquidGlass: "macOS Liquid Glass", vibrancy: "macOS 毛玻璃", mica: "Windows Mica", opaque: "系统不透明回退",
}[props.nativeMaterial]));

watch(tab, () => scroll.value?.scrollTo(0, 0));

function requestClose() {
  if (navigationBlocked.value) return;
  if (dirtySettings.value) confirmClose.value?.showModal();
  else emit("close");
}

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
    <div class="panel-heading settings-heading">
      <h2>设置</h2>
      <button type="button" aria-label="关闭" :disabled="navigationBlocked" @click="requestClose"><UiIcon name="x" /></button>
    </div>
    <nav class="panel-tabs segments" aria-label="设置类别">
      <button :aria-pressed="tab==='display'" :disabled="navigationBlocked" @click="tab='display'">外观与窗口</button>
      <button :aria-pressed="tab==='ai'" :disabled="navigationBlocked" @click="tab='ai'">AI 助手</button>
      <button :aria-pressed="tab==='about'" :disabled="navigationBlocked" @click="tab='about'">关于</button>
    </nav>
    <div ref="scroll" class="panel-scroll" :class="{ 'display-scroll': tab==='display' }">
      <div v-show="tab==='display'" class="display-sections" :inert="busy">
        <div>
          <section class="setting-card">
            <h3>窗口模式</h3>
            <div class="mode-grid" role="group" aria-label="显示方式">
              <button v-for="mode in modes" :key="mode.id" type="button" :aria-pressed="display.mode===mode.id"
                :aria-label="mode.label+' '+mode.hint" :title="mode.hint" @click="display.mode=mode.id">
                <UiIcon :name="mode.icon" :size="21" />{{ mode.label }}
              </button>
            </div>
          </section>
          <section class="setting-card">
            <h3>悬浮窗显示</h3>
            <div class="segments" role="group" aria-label="悬浮窗显示">
              <button v-for="mode in focusModes" :key="mode" :aria-pressed="display.focus===mode"
                @click="display.focus=mode">{{ focusLabels[mode] }}</button>
            </div>
            <div class="setting-row">
              <span>数量</span>
              <div class="segments count" role="group" aria-label="悬浮窗事项数量">
                <button v-for="count in [1,2,3]" :key="count" :aria-pressed="display.count===count"
                  :aria-label="count+' 项'" @click="display.count=count">{{ count }}</button>
              </div>
            </div>
            <label class="setting-row checklabel" title="进入单项贴条时吸附最近边角">
              <UiIcon name="magnet" /><span>自动吸附</span>
              <input class="switch" type="checkbox" v-model="display.snapEdge" aria-label="进入单项贴条时自动吸附最近边角">
            </label>
            <label class="setting-row checklabel" title="悬停或键盘聚焦时暂停">
              <UiIcon name="scroll" /><span>长标题自动滚动</span>
              <input class="switch" type="checkbox" v-model="display.marqueeTitles" aria-label="悬浮窗长标题自动缓慢滚动">
            </label>
          </section>
          <section class="setting-card">
            <h3>外观</h3>
            <h4><UiIcon name="monitor" />主题</h4>
            <div class="segments themes" role="group" aria-label="主题">
              <button v-for="theme in themes" :key="theme.id" :aria-pressed="display.theme===theme.id"
                @click="display.theme=theme.id"><UiIcon :name="theme.icon" :size="16" />{{ theme.label }}</button>
            </div>
            <h4><UiIcon name="layers" />窗口材质</h4>
            <div class="segments" role="group" aria-label="窗口材质">
              <button v-for="(label, surface) in surfaces" :key="surface" :aria-pressed="display.surface===surface"
                @click="display.surface=surface">{{ label }}</button>
            </div>
            <label class="setting-row checklabel">
              <UiIcon name="power" /><span>开机自动启动<small v-if="launch===null">当前系统无法读取开机启动状态</small></span>
              <input class="switch" type="checkbox" aria-label="开机自动启动" :checked="launch===true" :disabled="launch===null"
                @change="launch=($event.target as HTMLInputElement).checked">
            </label>
            <div class="material-note">
              <UiIcon name="sparkles" :size="20" />
              <div><strong>系统材质能力</strong><p class="muted">{{ materialName }}。开启系统减少透明度时使用实色。</p></div>
            </div>
          </section>
          <div class="settings-footer">
            <p v-if="modeBlocked" role="alert" class="panel-error">请先返回清单保存或取消待办草稿，再切换窗口。</p>
            <p v-if="issue" role="alert" class="panel-error">{{ issue }}</p>
            <button class="primary" type="button" aria-label="保存窗口设置" :aria-describedby="otherDirty ? 'window-save-blocked' : undefined"
              :disabled="navigationBlocked||otherDirty||modeBlocked" @click="saveDisplay">
              <span v-if="otherDirty" id="window-save-blocked">请先保存或还原{{ aiState.dirty ? ' AI 设置' : '快捷键设置' }}</span>
              <template v-else>{{ busy ? '正在保存…' : '保存窗口设置' }}</template>
            </button>
          </div>
        </div>
        <section class="setting-card shortcut-card">
          <h3>快捷录入</h3>
          <SettingsShortcut @state="shortcutState=$event" />
        </section>
      </div>
      <SettingsAiProviders v-show="tab==='ai'" @state="aiState=$event" />
      <UpdatePanel v-if="tab==='about'" :status="updateStatus" :backup-busy="backupBusy"
        :installation-blocked="installationBlocked||dirtySettings||navigationBlocked"
        @changed="emit('update',$event)" @install-pending="installPending=$event"
        @backup="(kind, trigger) => emit('backup', kind, trigger)" />
    </div>
    <dialog ref="confirmClose" class="settings-close" aria-labelledby="discard-title" aria-describedby="discard-note">
      <UiIcon name="alert" :size="34" />
      <h3 id="discard-title">尚有未保存的修改</h3>
      <p id="discard-note">退出设置将放弃当前更改。</p>
      <div>
        <button class="primary" autofocus @click="confirmClose?.close()">继续编辑</button>
        <button :disabled="navigationBlocked" @click="emit('close')">放弃并关闭</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.settings-panel { gap: 10px; }
.settings-heading h2 { font-size: 17px; font-weight: 650; }
.settings-heading button { width: 28px; height: 28px; display: grid; place-items: center; padding: 0; border: 0; background: transparent; }
.settings-panel .panel-tabs button:first-child, .themes button:first-child { flex-grow: 1.25; }
.settings-panel .panel-scroll { flex: 1; }
.settings-panel .display-scroll { scroll-padding-block: 4px 60px; }
.display-sections { flex: none; height: 100%; padding: 3px 4px 0; }
.setting-card { min-width: 0; }
.setting-card + .setting-card { margin-top: 15px; border-top: 1px solid var(--line); padding-top: 12px; }
.setting-card h3 { font-size: 15px; font-weight: 650; margin: 0 0 8px; }
.setting-card h4 { display: flex; align-items: center; gap: 9px; font-size: 13px; margin: 11px 0 7px; }
.mode-grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 6px; }
.setting-card .mode-grid button {
  display: grid; justify-items: center; align-content: center; gap: 7px;
  min-height: 64px; padding: 6px 1px; white-space: nowrap; border-radius: 11px; border: 1px solid var(--outline);
  background: var(--field); box-shadow: var(--control-shadow); font-size: 12px; font-weight: 550;
}
.mode-grid button[aria-pressed="true"] { border-color: var(--tint-line); color: var(--accent); background: var(--tint); font-weight: 650; }
.mode-grid button:hover:enabled { box-shadow: inset 0 0 0 1px var(--tint-line); }
.setting-card .setting-row {
  display: flex; align-items: center; gap: 10px; min-height: 44px;
  padding: 5px 3px; font-size: 13px; font-weight: 550; border-top: 1px solid var(--line);
}
.setting-row span { flex: 1; }
.setting-row small { display: block; color: var(--muted); font-weight: 400; }
.setting-card .segments + .setting-row { margin-top: 8px; }
.setting-card .count { width: 48%; }
.material-note {
  display: flex; align-items: start; gap: 10px; padding: 11px;
  background: var(--field); border: 1px solid var(--outline); border-radius: 12px; font-size: 13px;
}
.material-note .muted { margin-top: 4px; }
.settings-footer {
  position: sticky; bottom: 0; z-index: 1; display: grid; gap: 6px;
  margin-top: 12px; padding: 10px 4px 3px; border-top: 1px solid var(--line); background: var(--surface);
}
.settings-footer p { max-height: 22vh; overflow: auto; font-size: 12px; }
.settings-footer button { min-height: 37px; border-radius: 11px; font-size: 14px; }
.shortcut-card { display: flex; flex-direction: column; min-height: min(calc(100% + 10px), 365px); padding: 10px 0 6px; }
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
  .setting-card + .setting-card { margin-top: 10px; padding-top: 9px; }
  .setting-card h3 { margin-bottom: 6px; }
  .setting-card .mode-grid button { min-height: 58px; }
  .setting-card .setting-row { min-height: 38px; }
  .setting-card .segments + .setting-row { margin-top: 6px; }
}
@media (forced-colors: active) {
  .mode-grid button[aria-pressed="true"] { border-color: Highlight; }
}
</style>
