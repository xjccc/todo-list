<script setup lang="ts">
import UiIcon from "./UiIcon.vue";
import type { useSlashCommands } from "./slashCommands";

defineProps<{ slash: ReturnType<typeof useSlashCommands>; disabled: boolean }>();
</script>

<template>
  <div class="slash-commands">
    <div class="guide">
      <span>空格后可补充内容，回车预览</span>
      <button type="button" aria-label="收起指令推荐" :disabled="disabled" @mousedown.prevent @click="slash.dismiss">Esc 收起</button>
    </div>
    <div :id="slash.listId" role="listbox" aria-label="指令推荐">
      <button v-for="(item, index) in slash.items" :id="slash.listId + '-' + index" :key="item.name"
        role="option" type="button" tabindex="-1" :aria-selected="index === slash.selected" :disabled="disabled"
        @mousedown.prevent @click="slash.choose(index)">
        <UiIcon :name="item.icon" :size="16" />
        <strong>/{{ item.name }}</strong>
        <span>{{ item.hint }}</span>
        <UiIcon v-if="index === slash.selected" name="arrow-return" :size="15" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.slash-commands {
  display: flex; flex-direction: column; grid-column: 1/-1; align-self: stretch; min-width: 0; min-height: 0;
  border-top: 1px solid var(--line); font-size: 13px;
}
.guide { display: flex; align-items: center; justify-content: space-between; padding-left: 7px; color: var(--muted); font-size: 12px; }
.guide button { padding: 6px; min-height: 30px; }
[role=listbox] { overflow-y: auto; overscroll-behavior: contain; }
[role=option] {
  display: grid; grid-template-columns: 16px 4em 1fr 15px; align-items: center;
  gap: 7px; width: 100%; min-height: 34px; text-align: left; padding: 5px 7px;
}
strong { font-weight: 600; }
[role=option] span { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
[role=option]:enabled:hover { background: var(--option-hover); }
[role=option][aria-selected=true], [role=option][aria-selected=true]:hover { color: var(--selection-fg); background: var(--selection-bg); }
[role=option][aria-selected=true] span { color: inherit; }
@media (forced-colors: active) {
  [role=option][aria-selected=true] { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
