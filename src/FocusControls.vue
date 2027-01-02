<script setup lang="ts">
import { computed, ref } from "vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import UiIcon from "./UiIcon.vue";
import { focusLabels, focusModes, type FocusMode } from "./preferences";

const props = defineProps<{
  edge: boolean;
  warning?: boolean;
  focus: FocusMode;
  locked: boolean;
  cycleTitle: string;
  cycleKeys?: string;
}>();
const emit = defineEmits<{
  switch: [mode: "compact" | "edge" | "full", focus?: FocusMode];
  cycle: [];
  review: [];
  snap: [];
  settings: [];
}>();
const trigger = ref<HTMLButtonElement>();
const more = ref<HTMLButtonElement>();
const open = ref<"filters" | "actions" | null>(null);
const anchor = computed(() => open.value === "actions" ? more.value : trigger.value);

function close(restoreFocus: boolean) {
  if (restoreFocus) anchor.value?.focus();
  open.value = null;
}

function selectFocus(filter: FocusMode) {
  close(true);
  if (filter !== props.focus) emit("switch", props.edge ? "edge" : "compact", filter);
}
</script>

<template>
  <button ref="trigger" class="filter" :disabled="locked"
    :aria-label="'切换悬浮排序：' + focusLabels[focus]" title="切换悬浮排序"
    :aria-expanded="open==='filters'" aria-haspopup="dialog" @click="open = open==='filters' ? null : 'filters'">
    <UiIcon :name="focus==='upcoming' ? 'orbit' : focus==='highlights' ? 'star' : focus==='deadline' ? 'timer' : focus==='priority' ? 'flag' : 'calendar-check'" :size="17" />
    <strong>{{ focusLabels[focus] }}</strong><UiIcon name="chevron-down" :size="13"/>
  </button>
  <div class="controls">
    <button v-if="warning" class="review" aria-label="查看需核对的操作" title="操作失败或结果待核对"
      :disabled="locked" @click="close(false); emit('review')"><UiIcon name="alert" :size="17"/></button>
    <button :aria-label="edge ? '切换到完整清单' : '切换到单项贴条'" :title="cycleTitle"
      :aria-keyshortcuts="cycleKeys" :disabled="locked" @click="close(false); emit('cycle')">
      <UiIcon name="compact" :size="18" />
    </button>
    <button ref="more" aria-label="悬浮窗选项" title="悬浮窗选项" :disabled="locked" aria-haspopup="dialog"
      :aria-expanded="open==='actions'" @click="open = open==='actions' ? null : 'actions'">
      <UiIcon name="ellipsis" :size="20" />
    </button>
  </div>
  <AnchoredPopover v-if="open && anchor" :anchor="anchor"
    :label="open==='actions' ? '悬浮窗选项' : '切换悬浮排序'"
    :centered="edge" :width="edge ? 296 : open==='actions' ? 170 : 148" @dismiss="close">
    <div class="options" :class="{ 'edge-options': edge }">
      <div v-if="open==='filters'" role="group" aria-label="悬浮排序">
        <button v-for="filter in focusModes" :key="filter" :aria-pressed="focus===filter" :disabled="locked"
          :data-initial-focus="focus===filter ? '' : undefined"
          @click="selectFocus(filter)">
          {{ focusLabels[filter] }}<UiIcon v-if="focus===filter" name="check" :size="edge ? 14 : 16" />
        </button>
      </div>
      <div v-else class="options-actions">
        <button v-if="!edge" data-initial-focus :disabled="locked" @click="close(false); emit('switch','edge')"><UiIcon name="compact" />缩为单项贴条</button>
        <button v-else data-initial-focus :disabled="locked" @click="close(false); emit('switch','compact')"><UiIcon name="expand" />展开悬浮窗</button>
        <button :disabled="locked" @click="close(false); emit('switch','full')"><UiIcon name="list" />恢复完整清单</button>
        <button :disabled="locked" @click="close(true); emit('snap')"><UiIcon name="snap" />贴到最近的边</button>
        <button :disabled="locked" @click="close(false); emit('settings')"><UiIcon name="settings" />悬浮窗设置</button>
      </div>
    </div>
  </AnchoredPopover>
</template>

<style scoped>
.controls button.review { color: var(--warning); }
.filter {
  display: flex; align-items: center; justify-content: center; padding: 0 5px; height: 30px;
  gap: 5px; margin-left: -5px; font-size: 13px; font-weight: 500; color: var(--text);
}
.filter strong { font-weight: 600; }
.filter .ui-icon { color: var(--muted); }
.options button {
  display: flex; width: 100%; align-items: center; gap: 8px;
  font-size: 13px; min-height: 31px; padding: 6px 10px;
}
.options button[aria-pressed="true"] { background: var(--selection-bg); color: var(--selection-fg); font-weight: 600; }
.options:not(.edge-options) button[aria-pressed] svg { margin-left: auto; }
.edge-options [role="group"] {
  display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 2px 3px;
}
.edge-options [aria-pressed] { grid-column: span 2; justify-content: center; gap: 3px; padding: 2px; font-size: 12px; }
.edge-options [aria-pressed]:nth-last-child(-n+2) { grid-column: span 3; }
.edge-options button { min-height: 30px; }
.edge-options .options-actions {
  display: grid; grid-template-columns: 1fr 1fr; gap: 2px 4px;
}
.edge-options .options-actions button { padding: 2px 10px 2px 15px; }
</style>
