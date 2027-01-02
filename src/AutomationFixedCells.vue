<script setup lang="ts">
import { computed, ref } from "vue";
import type { Rule } from "./automation";
import { fixedCellRows } from "./sessionSteps";

const props = defineProps<{ rule: Rule; disabled: boolean }>();
defineEmits<{ copy: [text: string] }>();
const open = ref(false);
const rows = computed(() => fixedCellRows(props.rule));
</script>

<template>
  <details :open="open">
    <summary @click.prevent="open = !open">逐格复制固定内容</summary>
    <template v-if="open">
      <p v-if="!rows.length" role="alert">固定内容格式有误或含不安全字符，已停用复制。请编辑后重试。</p>
      <template v-else>
        <p>各分区分别计行，列号不含分区列。请确认目标单元格为空后手动粘贴。</p>
        <div v-for="row in rows" :key="row.label" class="row">
          <strong>{{ row.label }}</strong>
          <div v-for="cell in row.cells" :key="cell.label" class="cell">
            <div><p>{{ cell.label }}</p><span>{{ cell.text }}</span></div>
            <button type="button" :disabled="disabled" :aria-label="'复制' + row.label + ' · ' + cell.label"
              @click="$emit('copy', cell.text)">复制</button>
          </div>
        </div>
      </template>
    </template>
  </details>
</template>

<style scoped>
details[open] summary { margin-bottom: 6px; }
.row { display: grid; gap: 5px; margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--line); }
.cell { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 6px; }
button { color: var(--brand-ink); }
span { white-space: pre-wrap; -webkit-user-select: text; user-select: text; }
p[role=alert] { color: var(--warning); }
</style>
