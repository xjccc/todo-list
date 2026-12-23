<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { dateLabel, nextDay } from "./tasks";
import AnchoredPopover from "./AnchoredPopover.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ value: string | null; today: string; disabled: boolean; completed?: boolean; label: string; icon?: boolean }>();
const emit = defineEmits<{ change: [value: string | null] }>();
const open = ref(false);
const trigger = ref<HTMLButtonElement>();
const month = ref("");
const entering = ref(false);
const custom = ref("");
const dateInput = ref<HTMLInputElement>();
async function enterDate() {
  entering.value = true;
  custom.value = props.value ?? props.today;
  await nextTick();
  dateInput.value?.focus();
}
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
function calendarDate(year: number, month: number, date: number) {
  const value = new Date(0);
  value.setUTCFullYear(year, month, date);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}
const dateParts = computed(() => month.value.split("-").map(Number));
const monthTitle = computed(() => `${dateParts.value[0]} 年 ${dateParts.value[1]} 月`);
const canPrevious = computed(() => month.value > "0001-01");
const canNext = computed(() => month.value < "9999-12");
const days = computed(() => {
  const [year, m] = dateParts.value;
  const first = calendarDate(year, m - 1, 1);
  const leading = (first.getUTCDay() + 6) % 7;
  const total = calendarDate(year, m, 0).getUTCDate();
  return [...Array(leading).fill(null), ...Array.from({length: total}, (_, index) => {
    const date = index + 1;
    return { date, iso: `${month.value}-${String(date).padStart(2, "0")}` };
  })] as Array<{ date: number; iso: string } | null>;
});
function shiftMonth(amount: -1 | 1) {
  if ((amount < 0 && !canPrevious.value) || (amount > 0 && !canNext.value)) return;
  const [year, m] = dateParts.value;
  const next = calendarDate(year, m - 1 + amount, 1);
  month.value = next.toISOString().slice(0, 7);
}
function close(focus = false) {
  open.value = false;
  entering.value = false;
  if (focus) trigger.value?.focus();
}
function choose(value: string | null) {
  if (props.disabled) return;
  close(true);
  if (value !== props.value) emit("change", value);
}
function toggle() {
  if (open.value) close();
  else {
    month.value = (props.value ?? props.today).slice(0, 7);
    open.value = true;
  }
}
watch(() => props.disabled, disabled => { if (disabled) close(); });
</script>

<template>
  <div class="date-control">
    <button ref="trigger" type="button" class="date-button"
      :class="{ overdue: !completed && value && value < today, today: value === today }"
      :aria-label="label + '：' + dateLabel(value, today, completed)"
      :aria-haspopup="'dialog'" :aria-expanded="open" :disabled="disabled" @click="toggle">
      <UiIcon v-if="icon" name="calendar" :size="15" />
      {{ dateLabel(value, today, completed) }}
      <UiIcon v-if="icon" name="chevron-down" :size="13" />
    </button>
    <AnchoredPopover v-if="open && trigger" :anchor="trigger" label="选择日期" :width="278" @dismiss="close">
      <div class="calendar-header">
        <button type="button" aria-label="上个月" :disabled="!canPrevious" @click="shiftMonth(-1)"><UiIcon name="chevron-left" /></button>
        <button class="month-title" type="button" aria-label="输入日期" @click="enterDate" title="输入指定日期">{{ monthTitle }}</button>
        <button type="button" aria-label="下个月" :disabled="!canNext" @click="shiftMonth(1)"><UiIcon name="chevron-right" /></button>
      </div>
      <div v-if="entering" class="custom-date">
        <input ref="dateInput" v-model="custom" type="date" min="0001-01-01" max="9999-12-31" aria-label="指定日期" />
        <div class="date-options"><button type="button" :disabled="!custom || !/^\d{4}-\d{2}-\d{2}$/.test(custom)" @click="choose(custom)">确定</button><button type="button" @click="close(true)">取消</button></div>
      </div>
      <div v-else class="calendar-grid">
        <small v-for="weekday in weekdays" :key="weekday">{{ weekday }}</small>
        <template v-for="(day, index) in days" :key="index">
          <button v-if="day" type="button" :aria-label="day.iso" :aria-pressed="day.iso === value"
            :class="{ selected: day.iso === value, current: day.iso === today }" @click="choose(day.iso)">{{ day.date }}</button>
          <span v-else aria-hidden="true"></span>
        </template>
      </div>
      <div v-if="!entering" class="date-options">
        <button type="button" @click="choose(today)">今天</button>
        <button type="button" @click="choose(nextDay(today))" :disabled="today === '9999-12-31'">明天</button>
        <button type="button" @click="choose(null)">清除日期</button>
      </div>
    </AnchoredPopover>
  </div>
</template>

<style scoped>
.date-control { display:grid; justify-items:end; min-width:0; }
.date-button { display:inline-flex; align-items:center; justify-content:center; gap:4px; color:var(--muted); max-width:100%; font-size:12px; padding:5px 7px; border-radius:12px; white-space:nowrap; font-variant-numeric:tabular-nums; min-height:28px; }
.date-button.today { color:var(--accent); font-weight:650; background:var(--soft); }
.date-button.overdue { color:var(--danger); font-weight:650; }
.calendar-header {display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:4px;}
.calendar-header button {display:grid;place-items:center;width:30px;height:29px;line-height:1;color:var(--muted);border-radius:10px;}
.calendar-header .month-title {width:auto;font-size:14px;font-weight:650;padding:5px;color:var(--text);}
.custom-date input {width:100%;padding:8px;background:var(--soft);border:1px solid var(--line);}
.calendar-grid {display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px;text-align:center;}
.calendar-grid small {font-size:11px;color:var(--muted);padding:3px 0;}
.calendar-grid button {font-size:12px;min-width:0;height:28px;line-height:1;padding:0;border:1px solid transparent;border-radius:50%;}
.calendar-grid button.current {border-color:var(--accent);color:var(--accent);font-weight:650;}
.calendar-grid button.selected {background:var(--accent-fill);color:var(--accent-text);font-weight:650;}
.date-options {display:flex;gap:4px;border-top:1px solid var(--line);padding-top:7px;margin-top:7px;}
.date-options button {flex:1;font-size:12px;padding:7px 2px;background:var(--soft);}
</style>
