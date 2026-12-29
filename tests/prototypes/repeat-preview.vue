<script setup lang="ts">
import { computed, ref } from "vue";
import RepeatEditor from "../../src/RepeatEditor.vue";
import { validCalendarDate } from "../../src/tasks";
import type { Repeat } from "../../src/tasks";
import { repeatPreview } from "./repeat-preview";

defineProps<{ theme: "light" | "dark" }>();
const due = ref("2027-01-31");
const completed = ref("2027-01-31");
const rule = ref<Repeat | undefined>({ kind: "monthly", day: 31 });
const invalidEndField = ref(false);
const validDue = computed(() => validCalendarDate(due.value) ? due.value : null);
const result = computed(() => invalidEndField.value && rule.value
  ? { state: "invalid" as const, message: "结束日期无效，请重新选择。" }
  : repeatPreview(due.value, completed.value, rule.value));

function checkEndField(event: Event) {
  // A native date control may temporarily expose "" during an incomplete edit.
  // Do not interpret such a bad input as deliberately leaving the end unlimited.
  const target = event.target;
  if (target instanceof HTMLInputElement && target.id === "repeat-until") {
    invalidEndField.value = target.validity.badInput;
  }
}
function changeRule(next?: Repeat) {
  if (!next || next.kind !== rule.value?.kind) invalidEndField.value = false;
  rule.value = next;
}
function reset() {
  due.value = completed.value = "2027-01-31";
  rule.value = { kind: "monthly", day: 31 };
  invalidEndField.value = false;
}
</script>

<template>
  <main class="todo preview" :data-theme="theme">
    <header>
      <span class="eyebrow">隔离试用 · 合成待办</span>
      <h1>下次重复是哪天？</h1>
      <p class="muted">先试算，再了解规则。本页不会创建待办。</p>
    </header>
    <section class="card" aria-label="模拟任务">
      <h2>模拟任务 · 整理月度资料</h2>
      <div class="fields">
        <label for="preview-due">本次截止日期</label>
        <input id="preview-due" v-model="due" type="text" inputmode="numeric" placeholder="YYYY-MM-DD"
          autocomplete="off" :aria-invalid="!validDue">
        <label for="preview-completed">假设完成日期</label>
        <input id="preview-completed" v-model="completed" type="text" inputmode="numeric" placeholder="YYYY-MM-DD"
          autocomplete="off" :aria-invalid="!validCalendarDate(completed)">
      </div>
      <div class="rule" @input="checkEndField">
        <RepeatEditor :due-date="validDue" :model-value="rule" @update:model-value="changeRule" />
      </div>
    </section>

    <section class="card results" aria-label="预计日期" aria-live="polite">
      <h2>预计下次截止日期</h2>
      <p v-if="result.state === 'invalid'" class="panel-error" role="status">{{ result.message }}</p>
      <p v-else-if="result.state === 'none'" class="muted">未设置重复规则，无预计日期。</p>
      <p v-else-if="!result.dates.length" class="muted">没有下一次日期（已到结束日或超出年份范围）。</p>
      <template v-else>
        <ol>
          <li v-for="(date, index) in result.dates" :key="date">
            <span>{{ ["下一次", "再下一次", "第三次"][index] }}</span>
            <time :datetime="date">{{ date }}</time>
          </li>
        </ol>
        <p v-if="result.dates.length > 1" class="muted">后续日期均假设每次按期完成。</p>
        <p v-if="result.dates.length < 3" class="muted">此后已无下一次日期。</p>
      </template>
      <p class="safe">只是预计日期，不变更本次截止，也不会创建任务或提醒。</p>
    </section>
    <button type="button" class="reset" @click="reset">重置合成示例</button>
  </main>
</template>

<style scoped>
.preview { min-height: 100%; padding: 16px; background: var(--base); color: var(--text); display: grid; gap: 12px; align-content: start; }
header { display: grid; gap: 5px; }
.eyebrow { font-size: 12px; font-weight: 650; color: var(--brand-ink); }
h1 { margin: 0; font-size: 23px; line-height: 1.25; }
h2 { margin: 0; font-size: 14px; }
p { margin: 0; line-height: 1.45; }
.card { border: 1px solid var(--line); background: var(--surface); border-radius: 15px; padding: 13px; display: grid; gap: 11px; }
.fields, :deep(.repeat-editor) { display: grid; grid-template-columns: minmax(0, 102px) minmax(0, 1fr); gap: 6px 9px; align-items: center; }
.fields label, :deep(.repeat-editor label) { font-size: 13px; color: var(--muted); }
:deep(.repeat-editor label:first-child) { display: flex; align-items: center; gap: 5px; }
:deep(.repeat-editor label:not(:first-child)) { padding-left: 0; }
input, :deep(.repeat-editor input), :deep(.repeat-editor select) { width: 100%; padding: 8px; border: 1px solid var(--outline); border-radius: 9px; background: var(--field); }
input[aria-invalid="true"] { border-color: var(--danger); }
.rule { border-top: 1px solid var(--line); padding-top: 10px; }
ol { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
li { display: flex; align-items: center; justify-content: space-between; gap: 8px; background: var(--soft); border-radius: 9px; padding: 8px 10px; color: var(--muted); }
li:first-child { color: var(--brand-ink); background: var(--brand-soft); }
time { font-weight: 650; font-size: 15px; white-space: nowrap; font-variant-numeric: tabular-nums; }
li:first-child time { font-size: 17px; }
.safe { font-size: 12px; color: var(--muted); border-top: 1px solid var(--line); padding-top: 9px; }
.reset { justify-self: start; padding: 9px 12px; border: 1px solid var(--outline); background: var(--surface); color: var(--brand-ink); }
@media (min-width: 450px) {
  .fields, :deep(.repeat-editor) { grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr); gap: 9px; }
}
</style>
