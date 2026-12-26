<script setup lang="ts">
import { computed, ref } from "vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import UiIcon from "./UiIcon.vue";
import { focusLabels, focusModes, type FocusMode } from "./preferences";

const props = defineProps<{ edge: boolean; focus: FocusMode; locked: boolean }>();
const emit = defineEmits<{
  switch: [mode: "compact" | "edge" | "full", focus?: FocusMode];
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
  <button ref="trigger" class="filter" :class="{ 'compact-label': !edge }" :disabled="locked"
    :aria-label="edge ? '贴条选项' : '切换悬浮排序：' + focusLabels[focus]" :title="edge ? '贴条选项' : '切换悬浮排序'"
    :aria-expanded="open==='filters'" aria-haspopup="dialog" @click="open = open==='filters' ? null : 'filters'">
    <UiIcon v-if="edge" name="chevron-down" :size="16" />
    <template v-else>
      <UiIcon :name="focus==='upcoming' ? 'orbit' : focus==='highlights' ? 'star' : focus==='deadline' ? 'timer' : focus==='priority' ? 'flag' : 'calendar-check'" :size="17" />
      <strong>{{ focusLabels[focus] }}</strong><UiIcon name="chevron-down" :size="13"/>
    </template>
  </button>
  <div v-if="!edge" class="controls">
    <button ref="more" aria-label="悬浮窗选项" title="悬浮窗选项" :disabled="locked" aria-haspopup="dialog"
      :aria-expanded="open==='actions'" @click="open = open==='actions' ? null : 'actions'">
      <UiIcon name="ellipsis" :size="20" />
    </button>
  </div>
  <AnchoredPopover v-if="open && anchor" :anchor="anchor"
    :label="edge ? '贴条选项' : open==='actions' ? '悬浮窗选项' : '切换悬浮排序'"
    :centered="edge" :width="edge ? 296 : open==='actions' ? 170 : 148" @dismiss="close">
    <div class="options" :class="{ 'edge-options': edge }">
      <div v-if="open==='filters'" role="group" aria-label="悬浮排序">
        <button v-for="filter in focusModes" :key="filter" :aria-pressed="focus===filter" :disabled="locked"
          :data-initial-focus="focus===filter ? '' : undefined"
          @click="selectFocus(filter)">
          {{ focusLabels[filter] }}<UiIcon v-if="focus===filter" name="check" :size="edge ? 14 : 16" />
        </button>
      </div>
      <div v-if="edge || open==='actions'" class="options-actions">
        <button v-if="!edge" data-initial-focus :disabled="locked" @click="close(false); emit('switch','edge')"><UiIcon name="compact" />缩为单项贴条</button>
        <button v-else :disabled="locked" @click="close(false); emit('switch','compact')"><UiIcon name="expand" />展开悬浮窗</button>
        <button :disabled="locked" @click="close(false); emit('switch','full')"><UiIcon name="list" />恢复完整清单</button>
        <button :disabled="locked" @click="close(true); emit('snap')"><UiIcon name="snap" />贴到最近边角</button>
        <button :disabled="locked" @click="close(false); emit('settings')"><UiIcon name="settings" />悬浮窗设置</button>
      </div>
    </div>
  </AnchoredPopover>
</template>

<style scoped>
.filter { display: flex; align-items: center; justify-content: center; padding: 0 5px; height: 30px; }
.filter.compact-label {
  gap: 5px; margin-left: -5px; font-size: 14px; font-weight: 500; color: var(--muted);
}
.filter.compact-label { color: var(--brand-ink); }
.filter strong { font-weight: 650; }
.options button {
  display: flex; width: 100%; align-items: center; gap: 8px;
  font-size: 13px; min-height: 31px; padding: 6px 10px;
}
.options button[aria-pressed="true"] { background: var(--tint); color: var(--accent); font-weight: 600; }
.options:not(.edge-options) button[aria-pressed] svg { margin-left: auto; }
.edge-options [role="group"] {
  display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 1px 3px;
}
.edge-options [aria-pressed] { grid-column: span 2; justify-content: center; gap: 3px; padding: 2px; font-size: 12px; }
.edge-options [aria-pressed]:nth-last-child(-n+2) { grid-column: span 3; }
.edge-options button { min-height: 24px; }
.edge-options .options-actions {
  display: grid; grid-template-columns: 1fr 1fr; gap: 2px 4px;
  margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--line);
}
.edge-options .options-actions button { padding: 2px 10px 2px 15px; }
</style>
