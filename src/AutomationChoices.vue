<script setup lang="ts">
import { computed, ref } from "vue";
import type { DesktopChoice } from "./automation";

const props = defineProps<{ items: DesktopChoice[] }>();
const emit = defineEmits<{ choose: [identifier: string] }>();
const filter = ref("");
const choices = computed(() => {
  const query = filter.value.trim().toLowerCase();
  return props.items.filter(item =>
    item.name.toLowerCase().includes(query) || item.identifier.toLowerCase().includes(query));
});
</script>

<template>
  <input v-if="items.length>8" aria-label="筛选名称" v-model="filter" maxlength="160" placeholder="筛选" @keydown.enter.prevent>
  <p v-if="items.length && !choices.length">没有匹配项</p>
  <div v-if="choices.length" class="choices">
    <button v-for="item in choices" :key="item.identifier" type="button" @click="emit('choose', item.identifier)">
      {{ item.name }}
      <small v-if="item.name!==item.identifier">{{ item.identifier }}</small>
    </button>
  </div>
</template>

<style scoped>
.choices { display: grid; gap: 4px; grid-template-columns: minmax(0, 1fr); max-height: 154px; overflow: auto; }
button { text-align: left; padding: 6px 8px; overflow-wrap: anywhere; background: var(--soft); }
small { display: block; color: var(--muted); font-size: 12px; }
</style>
