<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { dateLabel, nextDay, shortDateLabel, validCalendarDate } from "./tasks";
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
const grid = ref<HTMLElement>();
const activeDay = ref("");
const description = computed(() => dateLabel(props.value, props.today, props.completed));
const customValid = computed(() => validCalendarDate(custom.value));
const tomorrow = computed(() => props.today < "9999-12-31" ? nextDay(props.today) : null);

async function enterDate() {
  entering.value = true;
  custom.value = props.value ?? props.today;
  await nextTick();
  dateInput.value?.focus();
}
const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
function calendarDate(year: number, month: number, date: number) {
  const value = new Date(0);
  value.setUTCFullYear(year, month, date);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}
const dateParts = computed(() => month.value.split("-").map(Number));
const monthTitle = computed(() => `${dateParts.value[0]}年${dateParts.value[1]}月`);
const canPrevious = computed(() => month.value > "0001-01");
const canNext = computed(() => month.value < "9999-12");
const days = computed(() => {
  const [year, m] = dateParts.value;
  const first = calendarDate(year, m - 1, 1);
  const leading = first.getUTCDay();
  const total = calendarDate(year, m, 0).getUTCDate();
  return Array.from({ length: leading + total }, (_, index) => {
    if (index < leading) return null;
    const date = index - leading + 1;
    return { date, iso: `${month.value}-${String(date).padStart(2, "0")}` };
  });
});
const tabDay = computed(() => [activeDay.value, props.value, props.today].find(day => day?.startsWith(month.value))
  ?? `${month.value}-01`);
const daySteps = new Map([["ArrowLeft", -1], ["ArrowRight", 1], ["ArrowUp", -7], ["ArrowDown", 7]]);
async function moveDay(event: KeyboardEvent) {
  const step = daySteps.get(event.key);
  if (!step) return;
  event.preventDefault();
  const [year, m, day] = tabDay.value.split("-").map(Number);
  const target = calendarDate(year, m - 1, day + step).toISOString().slice(0, 10);
  if (!validCalendarDate(target)) return;
  month.value = target.slice(0, 7);
  activeDay.value = target;
  await nextTick();
  grid.value?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
}
function shiftMonth(amount: -1 | 1) {
  if ((amount < 0 && !canPrevious.value) || (amount > 0 && !canNext.value)) return;
  const [year, m] = dateParts.value;
  const next = calendarDate(year, m - 1 + amount, 1);
  month.value = next.toISOString().slice(0, 7);
  activeDay.value = "";
}
function close(focus = false) {
  open.value = false;
  entering.value = false;
  activeDay.value = "";
  if (focus) trigger.value?.focus();
}
function choose(value: string | null) {
  if (props.disabled || (value !== null && !validCalendarDate(value))) return;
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
      :class="{ overdue: !completed && value && value < today, today: value === today, 'with-icon': icon }"
      :aria-label="label + '：' + description" :title="value ?? description"
      aria-haspopup="dialog" :aria-expanded="open" :disabled="disabled" @click="toggle">
      <UiIcon v-if="icon" name="calendar" :size="17" />
      {{ shortDateLabel(value, today, completed) }}
      <UiIcon v-if="icon" name="chevron-down" :size="14" />
    </button>
    <AnchoredPopover v-if="open && trigger" :anchor="trigger" label="选择日期" :width="258" @dismiss="close">
      <div v-if="entering" class="custom-date">
        <header><strong>输入日期</strong><button type="button" aria-label="关闭日期输入" @click="close(true)"><UiIcon name="x" :size="16" /></button></header>
        <input ref="dateInput" v-model="custom" type="date" min="0001-01-01" max="9999-12-31" required
          aria-label="指定日期" :aria-invalid="!customValid" />
        <p v-if="!customValid" role="alert"><UiIcon name="circle-alert" :size="15" /> 请输入有效日期（0001–9999 年）</p>
        <div class="date-options">
          <button type="button" class="primary" :disabled="!customValid" @click="choose(custom)">确定</button>
          <button type="button" @click="close(true)">取消</button>
        </div>
      </div>
      <template v-else>
        <div class="calendar-header">
          <button type="button" aria-label="上个月" :disabled="!canPrevious" @click="shiftMonth(-1)"><UiIcon name="chevron-left" /></button>
          <button class="month-title" type="button" aria-label="输入日期" @click="enterDate" title="输入指定日期">{{ monthTitle }}</button>
          <button type="button" aria-label="下个月" :disabled="!canNext" @click="shiftMonth(1)"><UiIcon name="chevron-right" /></button>
        </div>
        <div ref="grid" class="calendar-grid" @keydown="moveDay">
          <small v-for="weekday in weekdays" :key="weekday">{{ weekday }}</small>
          <template v-for="(day, index) in days" :key="index">
            <button v-if="day" type="button" :aria-label="day.iso" :aria-pressed="day.iso === value"
              :aria-current="day.iso === today ? 'date' : undefined" :tabindex="tabDay === day.iso ? 0 : -1"
              :data-initial-focus="tabDay === day.iso ? '' : undefined"
              :class="{ selected: day.iso === value, current: day.iso === today }" @click="choose(day.iso)">{{ day.date }}</button>
            <span v-else aria-hidden="true"></span>
          </template>
        </div>
        <div class="date-options calendar-shortcuts">
          <button type="button" :class="{ active: value === today }" @click="choose(today)">今天</button>
          <button type="button" :class="{ active: tomorrow && value === tomorrow }" :disabled="!tomorrow" @click="choose(tomorrow)">明天</button>
          <button type="button" :class="{ active: !value }" @click="choose(null)">清除日期</button>
        </div>
      </template>
    </AnchoredPopover>
  </div>
</template>

<style scoped>
.date-control { display: grid; justify-items: end; min-width: 0; }
.date-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 30px; max-width: 100%; padding: 3px 4px; border-radius: 9px;
  color: var(--muted); white-space: nowrap; font-size: 13.5px; font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.date-button.with-icon { padding-inline: 7px; font-size: 14px; border-radius: 12px; }
.date-button[aria-expanded="true"] { background: var(--soft); box-shadow: inset 0 0 0 1px var(--line); }
.date-button.overdue { color: var(--danger); font-weight: 600; }
.calendar-header, .custom-date header { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }
.calendar-header button, .custom-date header button { display: grid; place-items: center; width: 30px; height: 29px; padding: 0; }
.calendar-header .month-title { width: auto; font-size: 16px; font-weight: 620; padding: 0 8px; }
.calendar-grid {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); place-items: center;
  font-size: 14px; font-variant-numeric: tabular-nums;
}
.calendar-grid small { font-size: 13px; color: var(--muted); height: 27px; line-height: 25px; }
.calendar-grid button {
  width: 28px; height: 28px; padding: 0; line-height: 1;
  border: 1px solid transparent; border-radius: 50%;
}
.calendar-grid button.current { border-color: var(--accent); color: var(--accent); font-weight: 650; }
.calendar-grid button.selected { background: var(--accent-fill); color: var(--accent-text); border-color: transparent; font-weight: 650; }
.calendar-grid button:focus-visible { outline-offset: 0; }
.date-options { display: flex; gap: 8px; }
.date-options button { flex: 1; font-size: 13px; font-weight: 540; padding: 7px 2px; min-height: 32px; border-radius: 10px; }
.date-options button:not(.primary) { background-color: var(--soft); border: 1px solid var(--line); }
.date-options button.active { background: var(--tint); border-color: var(--tint-line); color: var(--accent); }
.date-options button:not(.primary):hover { border-color: var(--accent); }
.calendar-shortcuts { padding-top: 10px; margin: 10px 2px 2px; border-top: 1px solid var(--line); }
.calendar-shortcuts button:last-child { flex: 1.32; }
.custom-date { padding: 0 5px 5px; }
.custom-date strong { font-size: 16px; }
.custom-date input { width: 100%; padding: 8px; background: var(--field); border: 1px solid var(--line); border-radius: 9px; font-size: 15px; }
.custom-date input[aria-invalid="true"] { border-color: var(--danger); }
.custom-date p { font-size: 12px; margin: 8px 0; color: var(--danger); }
.custom-date .date-options { margin-top: 14px; }
@media (forced-colors: active) {
  .calendar-grid button.selected, .calendar-shortcuts button.active { border-color: Highlight; }
}
@media (max-height: 480px) {
  .calendar-grid button { width: 26px; height: 26px; }
  .calendar-grid small { height: 23px; line-height: 21px; }
  .calendar-header { margin-bottom: 3px; }
  .calendar-shortcuts { padding-top: 7px; margin-top: 7px; }
}
@media (max-height: 380px) {
  .calendar-grid button { width: 24px; height: 24px; font-size: 13px; }
  .calendar-header { margin-bottom: 2px; }
  .calendar-shortcuts { padding-top: 6px; margin-top: 6px; }
}
@media (max-height: 280px) {
  .calendar-header button { height: 24px; }
  .calendar-header .month-title { font-size: 14px; }
  .calendar-grid {
    max-height: calc(100vh - 100px); overflow: auto; scrollbar-width: thin;
    scroll-padding-block: 19px 2px;
  }
  .calendar-grid small {
    position: sticky; top: 0; z-index: 1; width: 100%; height: 18px; line-height: 18px;
    font-size: 12px; background: var(--surface);
  }
  .calendar-shortcuts { padding-top: 4px; margin: 4px 1px 0; }
  .calendar-shortcuts button { min-height: 27px; padding-block: 2px; font-size: 12px; }
}
</style>
