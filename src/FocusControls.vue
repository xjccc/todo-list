<script setup lang="ts">
import { ref } from "vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import UiIcon from "./UiIcon.vue";
import { focusLabels, type FocusMode } from "./preferences";

const props = defineProps<{ edge: boolean; focus: FocusMode; locked: boolean }>();
const emit = defineEmits<{
  switch: [mode: "compact" | "edge" | "full", focus?: FocusMode];
  snap: [];
  settings: [];
}>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);
const filters = ["priority", "deadline", "today"] as const;

function close(restoreFocus: boolean) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}

function selectFocus(filter: FocusMode) {
  close(true);
  if (filter !== props.focus) emit("switch", props.edge ? "edge" : "compact", filter);
}
</script>

<template>
  <button ref="trigger" class="filter" :class="{ chip: !edge }" :disabled="locked"
    :aria-label="edge ? '贴条选项' : '切换悬浮排序：' + focusLabels[focus]" :title="edge ? '贴条选项' : '切换悬浮排序'"
    :aria-expanded="open" aria-haspopup="dialog" @click="open = !open">
    <template v-if="!edge">{{ focusLabels[focus] }}</template><UiIcon name="chevron-down" :size="16" />
  </button>
  <AnchoredPopover v-if="open && trigger" :anchor="trigger" :label="edge ? '贴条选项' : '切换悬浮排序'"
    :width="edge ? 296 : 148" @dismiss="close">
    <div class="options" :class="{ 'edge-options': edge }">
      <div role="group" aria-label="悬浮排序">
        <button v-for="filter in filters" :key="filter" :aria-pressed="focus===filter" :disabled="locked"
          :data-initial-focus="focus===filter ? '' : undefined"
          @click="selectFocus(filter)">
          {{ focusLabels[filter] }}<UiIcon v-if="focus===filter" name="check" :size="16" />
        </button>
      </div>
      <div v-if="edge" class="options-actions">
        <button :disabled="locked" @click="close(false); emit('switch','compact')"><UiIcon name="expand" />展开悬浮窗</button>
        <button :disabled="locked" @click="close(false); emit('switch','full')"><UiIcon name="list" />恢复完整清单</button>
        <button :disabled="locked" @click="close(true); emit('snap')"><UiIcon name="snap" />贴到最近边角</button>
        <button :disabled="locked" @click="close(false); emit('settings')"><UiIcon name="settings" />悬浮窗设置</button>
      </div>
    </div>
  </AnchoredPopover>
  <div v-if="!edge" class="controls">
    <button aria-label="缩为单项贴条" title="缩为单项贴条" :disabled="locked" @click="emit('switch','edge')"><UiIcon name="compact" /></button>
    <button aria-label="贴到最近边角" title="贴到最近边角" :disabled="locked" @click="emit('snap')"><UiIcon name="snap" /></button>
    <button aria-label="恢复完整清单" title="恢复完整清单" :disabled="locked" @click="emit('switch','full')"><UiIcon name="expand" /></button>
    <button aria-label="悬浮窗设置" title="悬浮窗设置" :disabled="locked" @click="emit('settings')"><UiIcon name="ellipsis" :size="21" /></button>
  </div>
</template>

<style scoped>
.filter { display: flex; align-items: center; justify-content: center; padding: 0 5px; height: 30px; }
.chip {
  gap: 5px; padding: 0 13px; color: var(--accent); background: var(--tint); border: 1px solid var(--outline);
  font-size: 13.5px; font-weight: 600; border-radius: 18px;
}
.options button {
  display: flex; width: 100%; align-items: center; gap: 8px;
  font-size: 13px; min-height: 31px; padding: 6px 10px;
}
.options button[aria-pressed="true"] { background: var(--tint); color: var(--accent); font-weight: 600; }
.options button[aria-pressed] svg { margin-left: auto; }
.options-actions { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--line); }
.edge-options [role="group"], .edge-options .options-actions { display: grid; grid-template-columns: 1fr 1fr; }
.edge-options [role="group"] { grid-template-columns: .9fr 1fr 1.12fr; }
.edge-options [aria-pressed] { justify-content: center; padding-inline: 2px; gap: 2px; }
.edge-options [aria-pressed] svg { margin-left: 0; }
.edge-options button { font-size: 12px; padding-block: 4px; }
</style>
