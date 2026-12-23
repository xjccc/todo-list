<script setup lang="ts">
import { computed, ref } from "vue";
import UpdatePanel from "./UpdatePanel.vue";
import SettingsAiProviders from "./SettingsAiProviders.vue";
import SettingsShortcut from "./SettingsShortcut.vue";
import UiIcon from "./UiIcon.vue";
import type { UpdateStatus } from "./update";
import { desktop } from "./desktop";
import type { WindowMaterial } from "./desktop";
import type { PreferencesState, ViewMode } from "./preferences";

const props = defineProps<{
  preferences: PreferencesState; updateStatus: UpdateStatus|null;
  installationBlocked: boolean; initialTab?: "display"|"about"; nativeMaterial: WindowMaterial;
}>();
const emit = defineEmits<{ close: []; saved: [preferences: PreferencesState]; update: [status: UpdateStatus] }>();
const display = ref({...props.preferences.display});
const launch = ref(props.preferences.launchAtLogin);
const tab = ref<"display"|"ai"|"about">(props.initialTab ?? "display");
const busy = ref(false);
const issue = ref("");
const aiState = ref({dirty:false,busy:false});
const shortcutState = ref({dirty:false,busy:false});
const confirmClose = ref(false);
const displayDirty = computed(() => JSON.stringify(display.value) !== JSON.stringify(props.preferences.display)
  || launch.value !== props.preferences.launchAtLogin);
const dirtySettings = computed(() => displayDirty.value || aiState.value.dirty || shortcutState.value.dirty);
const navigationBlocked = computed(() => busy.value || aiState.value.busy || shortcutState.value.busy || props.updateStatus?.phase === "installing");
const modes: Array<{ id: ViewMode; label: string; icon: "expand"|"compact"|"snap"|"ellipsis"; hint: string }> = [
  {id:"full",label:"完整清单",icon:"expand",hint:"全部待办"},
  {id:"compact",label:"悬浮窗",icon:"compact",hint:"精简置顶"},
  {id:"edge",label:"边角贴条",icon:"snap",hint:"单项置顶"},
  {id:"menu",label:"仅菜单栏",icon:"ellipsis",hint:"按需打开"},
];
const materialName = computed(() => ({
  liquidGlass:"macOS Liquid Glass", vibrancy:"macOS 毛玻璃", mica:"Windows Mica", opaque:"系统不透明回退",
}[props.nativeMaterial]));
function requestClose() {
  if (navigationBlocked.value) return;
  if (dirtySettings.value) confirmClose.value = true;
  else emit("close");
}
async function saveDisplay() {
  if (navigationBlocked.value || aiState.value.dirty || shortcutState.value.dirty) return;
  busy.value = true;
  issue.value = "";
  try {
    emit("saved", await desktop.savePreferences({...display.value}, launch.value));
    emit("close");
  } catch (error) { issue.value = String(error); }
  finally { busy.value = false; }
}
</script>

<template>
  <section class="overlay-panel settings-panel" aria-label="应用设置">
    <div class="panel-heading settings-heading"><h2>设置</h2><button type="button" aria-label="关闭" :disabled="navigationBlocked" @click="requestClose"><UiIcon name="x" /></button></div>
    <nav class="panel-tabs" aria-label="设置类别">
      <button :aria-pressed="tab==='display'" :disabled="navigationBlocked" @click="tab='display'">外观与窗口</button>
      <button :aria-pressed="tab==='ai'" :disabled="navigationBlocked" @click="tab='ai'">AI 助手</button>
      <button :aria-pressed="tab==='about'" :disabled="navigationBlocked" @click="tab='about'">关于</button>
    </nav>
    <div class="panel-scroll">
      <div v-show="tab==='display'" class="display-sections">
        <h3>窗口</h3>
        <section class="setting-card">
          <div class="setting-label">显示方式</div>
          <div class="mode-grid" role="group" aria-label="显示方式">
            <button v-for="mode in modes" :key="mode.id" type="button" :aria-pressed="display.mode===mode.id" @click="display.mode=mode.id">
              <UiIcon :name="mode.icon" /><strong>{{mode.label}}</strong><small>{{mode.hint}}</small>
            </button>
          </div>
          <div class="setting-row"><label for="focus-order">悬浮窗显示</label><select id="focus-order" v-model="display.focus"><option value="priority">最重要优先</option><option value="deadline">最近截止</option><option value="today">今日未完成</option></select></div>
          <div class="setting-row"><span>悬浮窗事项数量</span><div class="setting-segment" role="group" aria-label="悬浮窗事项数量"><button v-for="count in [1,2,3]" :key="count" type="button" :aria-pressed="display.count===count" :aria-label="count+' 项'" @click="display.count=count">{{count}}</button></div></div>
          <label class="switch-row"><span>贴条自动吸附<small>进入单项贴条时吸附最近边角</small></span><input type="checkbox" v-model="display.snapEdge" aria-label="进入单项贴条时自动吸附最近边角"></label>
          <label class="switch-row"><span>长标题自动滚动<small>悬停、键盘聚焦时暂停</small></span><input type="checkbox" v-model="display.marqueeTitles" aria-label="悬浮窗长标题自动缓慢滚动"></label>
        </section>
        <h3>外观</h3>
        <section class="setting-card">
          <div class="setting-row"><span>主题</span><div class="setting-segment" role="group" aria-label="主题"><button type="button" :aria-pressed="display.theme==='system'" @click="display.theme='system'">跟随系统</button><button type="button" :aria-pressed="display.theme==='light'" @click="display.theme='light'">浅色</button><button type="button" :aria-pressed="display.theme==='dark'" @click="display.theme='dark'">深色</button></div></div>
          <div class="setting-row"><label for="material-select">窗口材质</label><select id="material-select" v-model="display.surface"><option value="system">系统材质</option><option value="dense">低透明度</option><option value="opaque">不透明</option></select></div>
          <p class="material-note"><span class="material-dot"></span> 原生材质能力：{{materialName}}<br>跟随系统模式遵循系统主题；系统减少透明度时使用实色。</p>
        </section>
        <h3>启动</h3>
        <section class="setting-card">
          <label class="switch-row"><span>开机自动启动<small>{{launch===null?'当前系统无法读取开机启动状态':'关闭窗口时保留菜单栏入口'}}</small></span><input type="checkbox" aria-label="开机自动启动" :checked="launch===true" :disabled="launch===null" @change="launch=($event.target as HTMLInputElement).checked"></label>
        </section>
        <h3>快捷录入</h3>
        <section class="setting-card shortcut-card"><SettingsShortcut @state="shortcutState=$event" /></section>
      </div>
      <SettingsAiProviders v-show="tab==='ai'" @state="aiState=$event" />
      <UpdatePanel v-if="tab==='about'" :status="updateStatus" :installation-blocked="installationBlocked||dirtySettings||navigationBlocked" @changed="emit('update',$event)" />
      <p v-if="issue" role="alert" class="panel-error">{{issue}}</p>
    </div>
    <div v-if="confirmClose" class="settings-close" role="alert">
      <p>有尚未保存的设置。</p><div><button @click="confirmClose=false">继续编辑</button><button :disabled="navigationBlocked" @click="emit('close')">放弃并关闭</button></div>
    </div>
    <div v-else-if="tab==='display'" class="settings-footer">
      <span class="muted">{{aiState.dirty||shortcutState.dirty?'请先保存其他设置':displayDirty?'尚未保存':'已保存'}}</span>
      <button class="primary" type="button" :disabled="navigationBlocked||aiState.dirty||shortcutState.dirty" @click="saveDisplay">保存窗口设置</button>
    </div>
  </section>
</template>

<style scoped>
.settings-panel {gap:12px;}
.settings-heading h2 {font-size:22px;font-weight:650;letter-spacing:-.035em;}
.settings-panel .settings-heading button {width:30px;height:30px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;color:var(--muted);}
.settings-heading svg {width:16px;height:16px;}
.settings-panel .panel-tabs {padding:3px;gap:3px;border-radius:13px;background:var(--soft);border:0;}
.settings-panel .panel-tabs button {border:0;border-radius:10px;font-size:12px;font-weight:550;padding:8px 4px;}
.settings-panel .panel-tabs button[aria-pressed="true"] {color:var(--accent);background:var(--segment);font-weight:650;box-shadow:0 1px 4px rgb(0 0 0 / .07);}
.display-sections {display:flex;flex-direction:column;gap:3px;padding:0 1px 7px;}
.display-sections h3 {font-size:12px;color:var(--muted);margin:14px 0 3px;font-weight:650;letter-spacing:.045em;}
.display-sections h3:first-child {margin-top:4px;}
.setting-card {border:0;border-radius:0;background:transparent;padding:0;min-width:0;}
.setting-label {font-size:13px;font-weight:600;padding:2px 0 6px;}
.mode-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding-bottom:7px;}
.mode-grid button {display:grid;grid-template-columns:22px minmax(0,1fr);grid-template-rows:auto auto;align-items:center;column-gap:9px;row-gap:2px;min-width:0;border:1px solid transparent!important;padding:8px 9px!important;border-radius:12px;text-align:left;}
.mode-grid button[aria-pressed="true"] {border-color:var(--control-border)!important;color:var(--accent);background:var(--segment)!important;}
.mode-grid svg {grid-row:1/3;width:20px;height:20px;justify-self:center;}
.mode-grid strong {font-size:12px;font-weight:650;}
.mode-grid small,.switch-row small {color:var(--muted);font-size:11px;line-height:1.45;display:block;font-weight:400;}
.setting-row,.switch-row {display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:40px;padding:8px 0;border-top:1px solid var(--line);font-size:12px;}
.setting-card > :first-child {border-top:0;}
.setting-row > span,.setting-row > label {flex:1;min-width:0;font-weight:600;}
.setting-row select {max-width:52%;text-align:right;padding:7px 9px;border:0;border-radius:9px;background:var(--soft);font-size:12px;}
.setting-segment {display:flex;gap:1px;border-radius:9px;background:var(--soft);padding:2px;flex-shrink:0;}
.setting-segment button {padding:5px 6px;font-size:11px;white-space:nowrap;border:0!important;background:transparent!important;}
.setting-segment button[aria-pressed="true"] {background:var(--segment)!important;color:var(--accent);font-weight:650;}
.settings-panel .panel-scroll label.switch-row {display:flex;flex-flow:row nowrap;gap:8px;align-items:center;font-weight:600;}
.switch-row span {flex:1;min-width:0;}
.switch-row input {appearance:none;width:34px;height:20px;position:relative;background:var(--soft);border:1px solid var(--control-border);border-radius:12px;flex-shrink:0;margin:0;cursor:pointer;}
.switch-row input::before {content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--muted);}
.switch-row input:checked {background:var(--accent-fill);border-color:var(--accent-fill);}
.switch-row input:checked::before {left:16px;background:var(--accent-text);}
.switch-row input:focus-visible {outline:2px solid var(--focus);outline-offset:2px;}
.material-note {font-size:11px;color:var(--muted);padding:6px 0 9px;text-align:left;}
.material-dot {display:inline-block;width:6px;height:6px;background:var(--accent);border-radius:50%;vertical-align:1px;}
.settings-footer {display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:10px;border-top:1px solid var(--line);flex-shrink:0;}
.settings-footer button {padding:9px 15px;font-size:13px;border-radius:11px;}
.shortcut-card {padding-block:6px;}
.settings-close {padding:9px;border:1px solid var(--line);border-radius:10px;background:var(--surface);font-size:12px;}
.settings-close p {margin:0 0 7px;}
.settings-close div {display:flex;justify-content:flex-end;gap:5px;}
.settings-close button {padding:6px;background:var(--soft);}
@media (forced-colors:active) { .switch-row input {appearance:auto;} .switch-row input::before{content:none;} }
</style>
