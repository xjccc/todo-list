<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { parseEntry } from "./quickDeadline";
import { localDay, operationId, validDeadline, type NewTask } from "./tasks";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ text: string; busy: boolean; pending: boolean; error?: string }>();
const emit = defineEmits<{ cancel: []; confirm: [items: NewTask[]] }>();
const dialog = ref<HTMLDialogElement>();
const now = new Date();
const lines = props.text.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
const tooMany = lines.length > 50;
const rows = ref((tooMany ? [] : lines).map(original => {
  const parsed = parseEntry(original, now);
  return {
    original,
    title: parsed?.title ?? original,
    dueDate: parsed?.dueDate ?? localDay(now),
    dueTime: parsed?.dueTime ?? "",
    minutes: parsed?.remindBefore ?? ("" as const),
    parsed: !!parsed,
  };
}));

type BatchRow = typeof rows.value[number];

function clearDependencies(event: Event, row: BatchRow) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement) || field.value || field.validity.badInput) return;
  if (field.type === "date") row.dueTime = "";
  row.minutes = "";
}

function restoreText(row: BatchRow) {
  row.title = row.original;
  row.dueDate = localDay(now);
  row.dueTime = "";
  row.minutes = "";
  row.parsed = false;
}

const problem = computed(() => {
  if (tooMany) return "每次最多添加 50 项，请分批粘贴。";
  if (!rows.value.length) return "没有可添加的待办。";
  for (const [index, row] of rows.value.entries()) {
    const prefix = "第 " + (index + 1) + " 项";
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
  // A partially entered date may expose an empty (otherwise optional) value.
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
      <h2 id="batch-title">批量添加</h2>
      <span class="muted">{{ tooMany ? lines.length : rows.length }} 项</span>
    </header>
    <div v-if="rows.length" class="batch-list">
      <section v-for="(row,index) in rows" :key="row.original + ':' + index" :aria-label="'待办 ' + (index+1)">
        <div class="title-line">
          <span class="muted">{{ index+1 }}</span>
          <input v-model="row.title" :aria-label="'第 ' + (index+1) + ' 项标题'" required :disabled="busy">
          <button :aria-label="'移除第 ' + (index+1) + ' 项'" :disabled="busy || rows.length===1"
            @click="rows.splice(index,1)"><UiIcon name="x" :size="17" /></button>
        </div>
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
          <button v-if="row.parsed" :disabled="busy" :title="row.original" @click="restoreText(row)">保留原文</button>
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
  color:var(--text); background:var(--base); border:1px solid var(--outline);
  width:min(520px,calc(100vw - 12px)); max-width:none; max-height:calc(100vh - 12px);
  padding:12px; border-radius:18px; box-shadow:var(--shadow);
}
dialog[open] { display:flex; flex-direction:column; gap:8px; }
dialog::backdrop { background:rgb(10 22 35 / .28); }
header,footer,.title-line,.options,.options label { display:flex; gap:6px; align-items:center; }
header { justify-content:space-between; }
h2 { font-size:16px; margin:0; }
.batch-list { min-height:74px; overflow:auto; scrollbar-width:thin; padding-inline:3px; }
section { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; padding:8px 1px; border-top:1px solid var(--line); }
.title-line span { min-width:1.5em; text-align:center; }
.title-line input { flex:1; }
input { color:var(--text); background:var(--field); border:1px solid var(--line); padding:5px; min-height:32px; }
.timing { display:grid; grid-template-columns:minmax(0,1.2fr) minmax(0,1fr); gap:6px; font-size:13px; }
.timing input { width:100%; }
.options { flex-wrap:wrap; }
.options input { width:78px; }
.options button { margin-left:auto; color:var(--focus); font-size:13px; }
button { min-height:30px; }
.title-line button { display:grid; place-items:center; min-width:30px; }
.panel-error { margin:0; font-size:13px; max-height:75px; overflow:auto; flex-shrink:0; }
footer { justify-content:flex-end; }
footer button { min-height:36px; padding-inline:13px; }
</style>
