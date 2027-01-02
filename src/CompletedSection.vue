<script setup lang="ts">
import UiIcon from "./UiIcon.vue";

defineProps<{ count: number; locked: boolean }>();
const expanded = defineModel<boolean>("expanded", { required: true });
const emit = defineEmits<{ clear: [] }>();
</script>

<template>
  <div class="completed-heading">
    <button type="button" class="completed-toggle" :aria-expanded="expanded && count > 0"
      :disabled="locked || !count" @click="expanded = !expanded">
      <UiIcon :name="expanded && count ? 'chevron-down' : 'chevron-right'" :size="15" />
      已完成 <span>{{ count }}</span>
    </button>
    <button v-if="expanded && count" type="button" class="clear-completed" :disabled="locked"
      aria-label="清空已完成事项" aria-haspopup="dialog" @click="emit('clear')">
      <UiIcon name="trash" :size="14" />清空
    </button>
  </div>
  <slot v-if="expanded && count" />
</template>

<style scoped>
.completed-heading, .completed-heading button { display: flex; align-items: center; }
.completed-heading { justify-content: space-between; gap: 8px; }
.completed-heading button { padding: 0 4px; min-height: 32px; color: var(--muted); font-weight: 500; }
.completed-heading button:focus-visible { outline-offset: -2px; }
.completed-heading .completed-toggle {
  flex: 1; min-height: 36px; gap: 7px; background: transparent; font-size: 13px;
}
.completed-toggle span { font-variant-numeric: tabular-nums; font-size: 12px; }
.completed-toggle:disabled { opacity: 1; }
.completed-toggle:enabled:hover { color: var(--focus); background: transparent; }
.completed-toggle[aria-expanded="true"] svg { color: var(--focus); }
.clear-completed { gap: 4px; font-size: 13px; }
.clear-completed:enabled:hover { color: var(--danger); background: var(--error-surface); }
.compact .completed-toggle { min-height: 38px; font-size: 13px; }
.edge .completed-heading { padding-inline: 15px 6px; }
.edge .completed-toggle { min-height: 52px; font-size: 14px; }
@media (max-height: 189px) {
  .edge .completed-heading .completed-toggle { min-height: 38px; }
  .edge:has(.banner) .completed-heading .completed-toggle { min-height: 28px; }
}
</style>
