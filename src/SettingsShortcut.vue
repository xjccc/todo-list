<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { shortcutApi, shortcutKeys, type ShortcutStatus } from "./shortcut";
import { isCompositionKey } from "./tasks";
import UiIcon from "./UiIcon.vue";

const emit = defineEmits<{ state: [state: { dirty: boolean; busy: boolean }] }>();
const status = shallowRef<ShortcutStatus | null>(null);
const enabled = ref(false);
const key = ref("Space");
const recording = ref(false);
const recorder = ref<HTMLButtonElement>();
const busy = ref(false);
const reading = ref(false);
const readFailed = ref(false);
const issue = ref("");
const notice = ref("");
const lastSaveError = ref("");
const feedback = ref<HTMLElement>();
const section = ref<HTMLElement>();
const dirty = computed(() => !!status.value && (enabled.value !== status.value.config.enabled || key.value !== status.value.config.key));
const warning = computed(() => {
  const message = status.value?.warning;
  // A failed replacement may leave the previous binding active. Keep independent rollback warnings.
  if (status.value?.active && !dirty.value && message === lastSaveError.value) return "";
  return message;
});
const command = computed(() => status.value?.modifier === "⌘ + Shift");
const keycaps = computed(() => command.value ? ["⌘", "⇧", key.value] : ["Ctrl", "Shift", key.value]);
const canSave = computed(() => status.value && !busy.value && !recording.value && !readFailed.value
  && (!enabled.value || status.value.supported) && (dirty.value || (enabled.value && !status.value.active)));

watch([issue, notice], () => feedback.value?.scrollIntoView({ block: "nearest" }), { flush: "post" });
watch([dirty, busy], () => emit("state", { dirty: dirty.value, busy: busy.value }), { immediate: true });

function clearFeedback() {
  issue.value = "";
  notice.value = "";
}

function restoreSaved() {
  if (!status.value) return;
  enabled.value = status.value.config.enabled;
  key.value = status.value.config.key;
  clearFeedback();
}

async function readStatus() {
  if (reading.value) return;
  reading.value = true;
  const initial = !status.value;
  try {
    status.value = await shortcutApi.status();
    readFailed.value = false;
    if (initial) restoreSaved();
  } catch {
    readFailed.value = true;
  } finally {
    reading.value = false;
  }
}
onMounted(readStatus);

function resetDefault() {
  recording.value = false;
  key.value = "Space";
  clearFeedback();
}

function startRecording() {
  clearFeedback();
  recording.value = true;
  recorder.value?.focus();
  section.value?.closest("section")?.scrollIntoView({ block: "start" });
}

function cancelRecording() {
  if (!recording.value) return;
  recording.value = false;
  clearFeedback();
}

function capture(event: KeyboardEvent) {
  if (!recording.value) return;
  if (event.key === "Tab") {
    cancelRecording();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || isCompositionKey(event, false)) return;
  if (event.key === "Escape") {
    cancelRecording();
    return;
  }
  if (["Control", "Meta", "Shift", "Alt"].includes(event.key)) return;

  // Match the physical key registered by the desktop shortcut API.
  const trigger = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.code;
  const primary = command.value ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!primary || !event.shiftKey || event.altKey || !shortcutKeys.includes(trigger)) {
    issue.value = "请按 " + status.value?.modifier + " 加空格、字母（Q 除外）或 F6–F12。";
    return;
  }
  key.value = trigger;
  cancelRecording();
}

async function save() {
  if (!canSave.value) return;
  busy.value = true;
  clearFeedback();
  try {
    status.value = await shortcutApi.save(enabled.value, key.value);
    lastSaveError.value = "";
    restoreSaved();
    notice.value = status.value.active ? "可在其他应用中试按。" : "快捷键已禁用。";
  } catch (error) {
    issue.value = String(error);
    lastSaveError.value = issue.value;
    await readStatus();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div ref="section" class="shortcut-settings" :class="{ recording }">
    <template v-if="readFailed">
      <p class="panel-error" role="alert">暂时无法读取快捷键设置。</p>
      <button :disabled="busy||reading" @click="readStatus">重新读取快捷键设置</button>
    </template>
    <p v-else-if="!status" role="status" class="muted">正在读取快捷键设置…</p>
    <template v-else>
      <label class="checklabel shortcut-switch">
        <UiIcon name="keyboard" /><span>启用全局快捷输入</span>
        <input class="switch" type="checkbox" v-model="enabled"
          :disabled="busy||(!status.supported&&!status.config.enabled)" @change="clearFeedback">
      </label>
      <template v-if="status.supported">
        <button ref="recorder" class="recorder" type="button" aria-label="录制快捷键"
          aria-describedby="shortcut-hint shortcut-status" :aria-pressed="recording" :disabled="busy"
          @click="startRecording" @keydown="capture" @blur="cancelRecording">
          <template v-if="recording">请按组合键</template>
          <template v-else>
            <span class="keycaps"><kbd v-for="cap in keycaps" :key="cap">{{ cap }}</kbd></span>
            <span class="edit-label"><UiIcon name="edit" :size="14" />修改</span>
          </template>
        </button>
        <div v-if="recording" class="keycaps example">
          <span class="keycaps"><kbd>{{ keycaps[0] }}</kbd><kbd>{{ keycaps[1] }}</kbd><kbd>Space</kbd></span>
          或
          <span class="keycaps"><kbd>{{ keycaps[0] }}</kbd><kbd>{{ keycaps[1] }}</kbd><kbd>K</kbd></span>
        </div>
        <div v-if="key!=='Space' || dirty || recording" class="shortcut-links">
          <button v-if="key!=='Space'" type="button" title="恢复默认快捷键，保留启用状态" :disabled="busy" @click="resetDefault">
            <UiIcon name="undo" :size="15" />恢复默认
          </button>
          <button v-if="recording" type="button" aria-label="取消录制" @pointerdown.prevent @click="cancelRecording"><kbd>Esc</kbd> 取消录制</button>
          <button v-else-if="dirty" type="button" :disabled="busy" @click="restoreSaved">还原已保存</button>
        </div>
        <p v-show="!recording || !issue" id="shortcut-hint" class="muted">
          {{ recording ? "支持空格、字母（Q 除外）或 F6–F12。" : "快捷键仅在应用运行时有效。录入默认在本机处理。开启自动发送后，符合条件的输入（包括搜索词）可能发给 AI 服务商。" }}
        </p>
        <p id="shortcut-status" class="muted" role="status">
          {{ status.active ? '已登记 ' + status.modifier + ' + ' + status.config.key : '未登记' }}<span v-if="dirty"> · 尚未保存</span>
        </p>
      </template>
      <p v-else class="muted">此环境暂不支持全局快捷键。</p>
    </template>
    <p v-if="issue || (!recording && !readFailed && warning)" ref="feedback" role="alert" class="shortcut-alert">
      <UiIcon name="circle-alert" :size="17" />{{ issue || warning }}
    </p>
    <p v-else-if="notice" ref="feedback" role="status" class="muted">{{ notice }}</p>
    <Teleport defer to="#shortcut-actions">
      <button class="primary save-shortcut" type="button" :disabled="!canSave" @click="save">
        {{ busy ? '正在保存…' : '保存快捷键设置' }}
      </button>
    </Teleport>
  </div>
</template>

<style scoped>
.shortcut-settings { display: flex; flex-direction: column; flex: 1; gap: 9px; min-width: 0; }
.shortcut-settings .shortcut-switch { gap: 9px; align-items: center; padding: 7px 1px; font-size: 14px; font-weight: 500; }
.shortcut-switch svg { color: var(--muted); }
.shortcut-switch span { flex: 1; }
.shortcut-settings .recorder {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 9px;
  padding: 10px; min-height: 50px; border-radius: var(--radius-group);
  border: 1px solid var(--hairline); background: var(--field);
}
.shortcut-settings .recorder:hover:enabled, .shortcut-links button:hover:enabled { background: var(--hover); }
.shortcut-settings .recorder[aria-pressed="true"] {
  justify-content: center; color: var(--brand-ink); border-color: var(--focus); background: var(--brand-soft);
  box-shadow: inset 0 0 0 1px var(--focus); font-size: 14px; font-weight: 550;
}
.keycaps { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px; }
.example { gap: 9px; font-size: 12px; }
.example .keycaps { flex-wrap: nowrap; }
.shortcut-settings kbd {
  display: inline-block; padding: 4px 6px; border: 1px solid var(--outline); border-radius: var(--radius-control);
  background: var(--surface); box-shadow: var(--control-shadow); font-family: inherit; font-size: 13px; line-height: 1.15; font-weight: 550;
}
.edit-label { display: flex; align-items: center; gap: 5px; color: var(--brand-ink); font-size: 13px; }
.shortcut-links { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
.shortcut-links button { display: flex; align-items: center; gap: 5px; padding: 3px; border: 0; background: transparent; color: var(--muted); font-size: 12px; }
.shortcut-settings p { margin: 0; overflow-wrap: anywhere; font-size: 12px; line-height: 1.5; }
#shortcut-status { font-variant-numeric: tabular-nums; color: var(--text); }
.shortcut-settings .shortcut-alert {
  display: flex; align-items: center; gap: 8px; padding: 8px 10px; font-size: 12px;
  border-radius: var(--radius-group); color: var(--warning); background: var(--warning-surface);
}
.recording { gap: 8px; }
.recording .shortcut-alert { order: 1; }
.recording .shortcut-links, .recording p.muted, .recording .primary { order: 2; }
.save-shortcut { min-height: 34px; width: 100%; font-size: 13px; }
@media (max-width: 340px) {
  .example { gap: 5px; }
  .example kbd { padding-inline: 4px; font-size: 12px; }
}
</style>
