<script setup lang="ts">
import { computed, ref } from "vue";
import { gridRanges } from "./gridRanges";
import type { SectionCopy } from "./sessionSteps";

const props = defineProps<{ layout: string; groups: SectionCopy[] }>();
defineEmits<{ copy: [text: string] }>();
const visible = ref(false);
const source = ref("");
const plan = computed(() => source.value && gridRanges(source.value, props.layout, props.groups));

// Native toggle events can coalesce across a quick close and reopen.
function toggle() {
  visible.value = !visible.value;
  if (!visible.value) source.value = "";
}
</script>

<template>
  <div class="grid-assist">
    <details :open="visible">
      <summary @click.prevent="toggle">核对原表空行</summary>
      <p>从目标姓名下复制完整表格，含表头、分区列和末尾空行。仅在本机检查，收起即清除。</p>
      <textarea aria-label="原表内容" v-model="source" placeholder="在此粘贴原表，保留空白行" spellcheck="false" autocomplete="off"/>
      <template v-if="plan">
        <p v-if="'issue' in plan" role="alert">{{ plan.issue }}</p>
        <template v-else>
          <p role="status">已跳过 {{ plan.skipped }} 行相同记录。{{ plan.ranges.length ? "范围以粘入表格左上角为 A1，请核对原表仍为空、无公式或合并后手动粘贴。" : "无需再填。" }}</p>
          <div v-for="group in plan.ranges" :key="group.section">
            <button class="copy-rows" type="button" @click="$emit('copy',group.text)">复制{{ group.section }} · {{ group.range }}</button>
            <pre>{{ group.text }}</pre>
          </div>
        </template>
      </template>
    </details>
    <template v-if="!visible">
      <p>按分区复制，不含分区名和表头。请核对列顺序，手动粘贴到对应分区的连续空白行。</p>
      <button v-for="group in groups" :key="group.section" type="button" class="copy-rows"
        @click="$emit('copy',group.text)">复制{{ group.section }}（{{ group.count }} 行）</button>
    </template>
  </div>
</template>

<style scoped>
.grid-assist { display: grid; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
details > * + * { margin-top: 6px !important; }
textarea, button { width: 100%; }
.copy-rows { overflow-wrap: anywhere; color: var(--brand-ink); }
p[role=alert] { color: var(--warning); }
pre { white-space: pre-wrap; tab-size: 2; font: inherit; font-size: 12px; user-select: text; }
</style>
