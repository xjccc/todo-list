<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { parseEntry } from "./quickDeadline";
import { localDay, operationId, shortDateLabel, validDeadline, type NewTask } from "./tasks";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ text: string; busy: boolean; pending: boolean; error?: string }>();
const emit = defineEmits<{ cancel: []; confirm: [items: NewTask[]] }>();
const dialog = ref<HTMLDialogElement>();
const now = new Date();
const today = localDay(now);
const lines = props.text.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
const tooMany = lines.length > 50;
const rows = ref((tooMany ? [] : lines).map((original, key) => {
  const parsed = parseEntry(original, now);
  return {
    key,
    original,
    title: parsed?.title ?? original,
    dueDate: parsed?.dueDate ?? today,
    dueTime: parsed?.dueTime ?? "",
    minutes: parsed?.remindBefore ?? ("" as const),
    parsed: !!parsed,
    needsBoundaryReview: !!parsed?.needsBoundaryReview,
    expanded: false,
  };
}));

type BatchRow = typeof rows.value[number];

function toggleTiming(row: BatchRow) {
  // Native controls may have an incomplete value even when v-model looks empty.
  if (row.expanded) {
    const invalid = dialog.value?.querySelector<HTMLInputElement>("#timing-" + row.key + " input:invalid");
    if (invalid) {
      invalid.reportValidity();
      return;
    }
  }
  row.expanded = !row.expanded;
}

function clearDependencies(event: Event, row: BatchRow) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement) || field.value || field.validity.badInput) return;
  if (field.type === "date") row.dueTime = "";
  row.minutes = "";
}

function restoreText(row: BatchRow) {
  row.title = row.original;
  row.dueDate = today;
  row.dueTime = "";
  row.minutes = "";
  row.parsed = false;
  row.needsBoundaryReview = false;
  row.expanded = false;
  dialog.value?.querySelector<HTMLInputElement>("#batch-title-" + row.key)?.focus();
}

const problem = computed(() => {
  if (tooMany) return "每次最多添加 50 项，请分批粘贴。";
  if (!rows.value.length) return "没有可添加的待办。";
  for (const [index, row] of rows.value.entries()) {
    const prefix = "第 " + (index + 1) + " 项";
    if (row.needsBoundaryReview) return prefix + "的时间与标题需要核对。";
    if (!row.title.trim() || Array.from(row.title.trim()).length > 2000) {
      return prefix + "标题需为 1–2000 个字符。";
    }
    if (!validDeadline(row.dueDate || null, row.dueTime || null)) return prefix + "日期或时间无效。";
    if (row.minutes !== "" && (!row.dueTime || !Number.isInteger(row.minutes) || row.minutes < 1 || row.minutes > 10080)) {
      return prefix + "提前时间需为 1–10080 分钟。";
    }
  }
  return "";
});

function confirm() {
  if (props.busy || problem.value) return;
  for (const field of dialog.value?.querySelectorAll("input") ?? []) {
    if (!field.reportValidity()) return;
  }
  emit("confirm", rows.value.map(row => ({
    id: operationId(), title: row.title.trim(),
    dueDate: row.dueDate || null, dueTime: row.dueTime || null,
    ...(row.minutes === "" ? {} : { schedule: { remindBefore: row.minutes } }),
  })));
}

// Keep the edited rows intact while the parent retries a frozen receipt.
watch(() => props.pending, pending => {
  if (pending) dialog.value?.close();
  else dialog.value?.showModal();
}, { flush: "post" });
onMounted(() => { if (!props.pending) dialog.value?.showModal(); });
</script>

<template>
  <dialog ref="dialog" aria-labelledby="batch-title" @cancel.prevent="!busy && emit('cancel')" @keydown.stop>
    <header>
      <span class="batch-icon"><UiIcon name="rows" :size="19" /></span>
      <h2 id="batch-title">批量添加</h2>
    </header>
    <div v-if="rows.length" class="batch-list">
      <section v-for="(row,index) in rows" :key="row.key" :aria-label="'待办 ' + (index+1)">
        <div class="title-line">
          <span class="index">{{ index+1 }}</span>
          <input :id="'batch-title-' + row.key" v-model="row.title" :aria-label="'第 ' + (index+1) + ' 项标题'"
            required :disabled="busy" placeholder="待办标题">
          <button class="summary" :disabled="busy" :aria-expanded="row.expanded"
            :aria-controls="row.expanded ? 'timing-' + row.key : undefined"
            :title="row.expanded ? '收起时间设置' : '调整日期、时间和提醒'" @click="toggleTiming(row)">
            <span class="sr-only">第 {{ index+1 }} 项，</span>
            <UiIcon name="calendar" :size="14" />
            {{ shortDateLabel(row.dueDate || null, today, true, row.dueTime) }}
            <span v-if="row.minutes !== ''" class="lead">
              <UiIcon name="bell" :size="13" /><span class="sr-only">提前</span>{{ row.minutes }} 分钟
            </span>
            <UiIcon class="chevron" name="chevron-down" :size="13" />
          </button>
          <button v-if="rows.length > 1" class="remove" :aria-label="'移除第 ' + (index+1) + ' 项'" :disabled="busy"
            @click="rows.splice(index,1)"><UiIcon name="x" :size="16" /></button>
        </div>
        <div v-if="row.needsBoundaryReview" class="boundary-review">
          <span>时间与标题连续，请核对</span>
          <button :disabled="busy" @click="row.needsBoundaryReview = false">确认解析</button>
          <button :disabled="busy" :title="row.original" @click="restoreText(row)">保留原文</button>
        </div>
        <div v-if="row.expanded" :id="'timing-' + row.key" class="details">
          <div class="timing">
            <input v-model="row.dueDate" type="date" min="0001-01-01" max="9999-12-31"
              :aria-label="'第 ' + (index+1) + ' 项日期'" :disabled="busy"
              @input="clearDependencies($event,row)">
            <input v-model="row.dueTime" type="time" :disabled="busy || !row.dueDate"
              :aria-label="'第 ' + (index+1) + ' 项时间'" @input="clearDependencies($event,row)">
          </div>
          <div v-if="row.parsed || row.dueTime" class="options">
            <label v-if="row.dueTime" class="muted">提前
              <input v-model="row.minutes" type="number" min="1" max="10080" step="1" placeholder="0"
                :aria-label="'第 ' + (index+1) + ' 项提前分钟'" :disabled="busy">
              分钟
            </label>
            <button v-if="row.parsed && !row.needsBoundaryReview" :disabled="busy" :title="row.original" @click="restoreText(row)">保留原文</button>
          </div>
        </div>
      </section>
    </div>
    <p v-if="problem || error" role="alert" class="panel-error">{{ problem || error }}</p>
    <footer>
      <button :disabled="busy" @click="emit('cancel')">取消</button>
      <button v-if="!tooMany" class="primary" :disabled="busy || !!problem" @click="confirm">
        {{ busy ? '正在添加…' : '确认添加 ' + rows.length + ' 项' }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  color:var(--text);
  background:var(--base);
  border:1px solid var(--hairline);
  width:min(520px,calc(100vw - 12px));
  max-width:none;
  max-height:calc(100vh - 12px);
  padding:14px;
  border-radius:22px;
  box-shadow:var(--shadow);
}
dialog[open] { display:flex; flex-direction:column; gap:10px; }
dialog::backdrop { background:rgb(13 36 65 / .24); -webkit-backdrop-filter:blur(6px); backdrop-filter:blur(6px); }
header,footer,.title-line,.options,.options label,.summary,.lead { display:flex; align-items:center; gap:6px; }
header { gap:10px; padding-inline:3px; }
.batch-icon,.remove { display:grid; place-items:center; flex:none; width:32px; height:32px; border-radius:11px; }
.batch-icon { color:var(--brand-ink); background:var(--brand-soft); }
h2 { font-size:16px; margin:0; }
.batch-list {
  container-type:inline-size;
  min-height:60px;
  overflow:auto;
  scrollbar-width:thin;
  border-block:1px solid var(--hairline);
  padding-inline:2px;
}
section { padding-block:6px; }
section + section { border-top:1px solid var(--hairline); }
.index { min-width:1.5em; text-align:center; font-variant-numeric:tabular-nums; font-size:12px; color:var(--muted); }
input { padding:5px; min-height:32px; }
.title-line input { flex:1; text-overflow:ellipsis; }
.title-line input:is(:hover,:focus) { background:var(--field); }
.title-line input:invalid { box-shadow:inset 0 0 0 1px var(--danger); }
button { min-height:30px; }
.summary {
  flex:none;
  padding:4px 8px;
  font-size:12px;
  font-variant-numeric:tabular-nums;
  color:var(--brand-ink);
  border-radius:12px;
  background:var(--brand-soft);
  gap:5px;
}
.summary[aria-expanded="true"] { box-shadow:inset 0 0 0 1px var(--brand); }
.summary[aria-expanded="true"] .chevron { transform:rotate(180deg); }
.lead { gap:3px; padding-left:6px; border-left:1px solid var(--line); }
.remove { color:var(--muted); }
.remove:enabled:hover { color:var(--danger); background:var(--error-surface); }
.details { display:grid; gap:6px; padding:8px; margin:5px 0 2px; border-radius:14px; background:var(--soft); }
.details input { color:var(--text); background:var(--field); border:1px solid var(--line); }
.timing { display:grid; grid-template-columns:minmax(0,1.2fr) minmax(0,1fr); gap:6px; font-size:13px; }
.timing input { width:100%; }
.boundary-review { display:flex; align-items:center; flex-wrap:wrap; gap:4px 6px; padding:4px 0; color:var(--muted); font-size:12px; }
.boundary-review button { color:var(--brand-ink); min-height:30px; padding:4px 6px; }
.options { flex-wrap:wrap; }
.options input { width:76px; }
.options button { margin-left:auto; color:var(--brand-ink); font-size:13px; }
.panel-error { margin:0; font-size:13px; max-height:75px; overflow:auto; flex-shrink:0; }
footer { flex:none; justify-content:flex-end; gap:8px; }
footer button { min-height:36px; padding-inline:13px; }
@container (max-width:410px) {
  .title-line { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:0 5px; }
  .title-line input { width:100%; }
  .summary { grid-row:2; grid-column:2 / -1; justify-self:start; max-width:100%; flex-wrap:wrap; min-height:27px; }
  .remove { grid-row:1; grid-column:3; }
}
@media (forced-colors:active) {
  dialog,.summary,.details input { border:1px solid CanvasText; }
}
</style>
