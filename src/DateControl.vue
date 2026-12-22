<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { dateLabel, nextDay } from "./tasks";

const props = defineProps<{ value: string | null; today: string; disabled: boolean; completed?: boolean; label: string }>();
const emit = defineEmits<{ change: [value: string | null] }>();
const open = ref(false);
const picking = ref(false);
const custom = ref("");
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const dateInput = ref<HTMLInputElement>();

function close(focus = false) {
  open.value = false;
  picking.value = false;
  if (focus) trigger.value?.focus();
}

function choose(value: string | null) {
  close(true);
  if (value !== props.value) emit("change", value);
}

function toggle() {
  if (open.value) close();
  else open.value = true;
}

async function chooseDate() {
  custom.value = props.value ?? props.today;
  picking.value = true;
  await nextTick();
  dateInput.value?.focus();
}

function dismiss(event: PointerEvent) {
  if (event.target instanceof Node && !root.value?.contains(event.target)) close();
}

onMounted(() => document.addEventListener("pointerdown", dismiss));
onBeforeUnmount(() => document.removeEventListener("pointerdown", dismiss));
</script>

<template>
  <div ref="root" class="date-control" @keydown.esc.stop="close(true)">
    <button ref="trigger" type="button" class="date-button"
      :class="{ overdue: !completed && value && value < today, today: value === today }"
      :aria-label="label + '：' + dateLabel(value, today, completed)"
      :aria-expanded="open" :disabled="disabled" @click="toggle">
      {{ dateLabel(value, today, completed) }}
    </button>
    <div v-if="open" class="date-panel" aria-label="日期选项">
      <div v-if="!picking" class="date-options">
        <button type="button" :disabled="disabled" @click="choose(today)">今天</button>
        <button type="button" :disabled="disabled" @click="choose(nextDay(today))">明天</button>
        <button type="button" :disabled="disabled" @click="chooseDate">选择日期</button>
        <button type="button" :disabled="disabled" @click="choose(null)">清除日期</button>
      </div>
      <div v-else class="custom-date">
        <input ref="dateInput" v-model="custom" aria-label="指定日期" type="date" min="0001-01-01" max="9999-12-31" />
        <div class="date-options">
          <button type="button" :disabled="!custom || disabled" @click="choose(custom)">确定</button>
          <button type="button" @click="close(true)">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.date-control { display: grid; justify-items: end; min-width: 0; }
.date-button { color: var(--muted); max-width: 100%; font-size: 12px; padding: 5px 3px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.date-button.today { color: var(--accent); font-weight: 600; }
.date-button.overdue { color: var(--danger); font-weight: 650; }
.date-panel { padding: 5px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 2px 7px rgba(20, 30, 40, .12); margin-block: 4px; }
.date-options { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; }
.date-options button { font-size: 12px; padding: 7px 5px; background: var(--soft); }
.custom-date { display: grid; gap: 5px; }
.custom-date input { width: 100%; }
</style>
