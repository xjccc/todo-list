<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { dateLabel, isOverdue, nextDay, shortDateLabel, validCalendarDate, validClockTime, validDeadline, type Deadline } from "./tasks";
import AnchoredPopover from "./AnchoredPopover.vue";
import QuickTimes from "./QuickTimes.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  value: string | null;
  time?: string | null;
  today: string;
  now: string;
  disabled: boolean;
  completed?: boolean;
  label: string;
  draft?: boolean;
}>();
const emit = defineEmits<{ change: [deadline: Deadline] }>();
const open = ref(false);
const stale = ref(false);
const staleClose = ref<HTMLButtonElement>();
const trigger = ref<HTMLButtonElement>();
const month = ref("");
const entering = ref(false);
const custom = ref("");
const timed = ref(false);
const customTime = ref("");
const timeBlurred = ref(false);
const dateInput = ref<HTMLInputElement>();
const timeInput = ref<HTMLInputElement>();
const grid = ref<HTMLElement>();
const activeDay = ref("");
const description = computed(() => dateLabel(props.value, props.today, props.completed, props.time, props.now));
const customValid = computed(() => validCalendarDate(custom.value));
const timeValid = computed(() => !timed.value || validClockTime(customTime.value));
const timeError = computed(() => !timeValid.value && !!customTime.value &&
  (timeBlurred.value || customTime.value.length >= 5));
const tomorrow = computed(() => props.today < "9999-12-31" ? nextDay(props.today) : null);
const timeAction = computed(() => props.time ? "调整时间 " + props.time : "添加时间");

async function enterDate(editTime = false) {
  entering.value = true;
  custom.value = props.value ?? props.today;
  timed.value = editTime || !!props.time;
  customTime.value = props.time ?? "";
  await nextTick();
  if (editTime) focusTime();
  else dateInput.value?.focus();
}
function focusTime() {
  timeBlurred.value = false;
  timeInput.value?.focus();
  timeInput.value?.select();
}
function toggleTime() {
  if (timed.value) nextTick(focusTime);
}
// WebKit draws an empty native time field as 12:30. Keep the displayed text
// and the minute-precision value in sync without filling in missing minutes.
function updateTime(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  if (event instanceof InputEvent && event.isComposing) return;
  timeBlurred.value = false;
  // Do not reinsert a colon the user just removed.
  if (event instanceof InputEvent && event.inputType.startsWith("delete")) {
    customTime.value = input.value;
    return;
  }
  customTime.value = input.value.replace("：", ":")
    .replace(/^(\d{2})(\d{2})$/, "$1:$2")
    .replace(/^(\d):(\d{2})$/, "0$1:$2");
  if (input.value !== customTime.value) input.value = customTime.value;
}
function confirmDeadline() {
  if (!dateInput.value?.validity.valid || !timeValid.value) return;
  if (timed.value && timeInput.value?.value !== customTime.value) return;
  choose(custom.value, timed.value ? customTime.value : null);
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
function choose(dueDate: string | null, dueTime = dueDate ? props.time ?? null : null) {
  if (props.disabled || stale.value || !validDeadline(dueDate, dueTime)) return;
  close(true);
  if (dueDate !== props.value || dueTime !== (props.time ?? null)) emit("change", { dueDate, dueTime });
}
function toggle() {
  if (open.value) close();
  else {
    month.value = (props.value ?? props.today).slice(0, 7);
    stale.value = false;
    open.value = true;
  }
}
watch(() => props.disabled, disabled => { if (disabled) close(); });
watch([() => props.value, () => props.time], () => {
  if (open.value && !props.draft) {
    stale.value = true;
    nextTick(() => staleClose.value?.focus());
  }
});
</script>

<template>
  <div class="date-control">
    <button ref="trigger" type="button" class="date-button"
      :class="{ overdue: !completed && isOverdue(value, today, time, now), today: value === today, 'with-icon': draft }"
      :aria-label="label + '：' + description" :title="value ? [value, time].filter(Boolean).join(' ') : description"
      aria-haspopup="dialog" :aria-expanded="open" :disabled="disabled" @click="toggle">
      <UiIcon v-if="draft" name="calendar" :size="17" />
      {{ shortDateLabel(value, today, completed, time, now) }}
      <UiIcon v-if="draft" name="chevron-down" :size="14" />
    </button>
    <AnchoredPopover v-if="open && trigger" :anchor="trigger" label="选择日期" :width="276" align-end @dismiss="close">
      <div v-if="stale" class="custom-date">
        <p role="alert">截止日期或时间已在其他窗口更改，请重新选择。</p>
        <div class="date-options"><button ref="staleClose" class="primary" @click="close(true)">关闭</button></div>
      </div>
      <form v-else-if="entering" class="custom-date" novalidate @submit.prevent="confirmDeadline">
        <header><strong>{{ timed ? '截止日期与时间' : '输入日期' }}</strong><button type="button" aria-label="关闭日期输入" @click="close(true)"><UiIcon name="x" :size="16" /></button></header>
        <input ref="dateInput" v-model="custom" type="date" min="0001-01-01" max="9999-12-31" required
          aria-label="指定日期" :aria-invalid="!customValid" :aria-describedby="customValid ? undefined : 'deadline-date-error'" />
        <p v-if="!customValid" id="deadline-date-error" role="alert"><UiIcon name="circle-alert" :size="15" />请输入有效日期（0001–9999 年）</p>
        <label class="time-switch">
          <UiIcon name="clock" :size="16" />设置截止时间
          <input class="switch" type="checkbox" v-model="timed" @change="toggleTime">
        </label>
        <div v-if="timed" class="time-field">
          <input ref="timeInput" :value="customTime" type="text" inputmode="numeric" required
            placeholder="时:分" autocomplete="off" spellcheck="false" aria-label="截止时间"
            :aria-invalid="timeError" aria-describedby="deadline-time-hint"
            @input="updateTime" @compositionend="updateTime" @blur="timeBlurred = true" />
          <span id="deadline-time-hint"><UiIcon v-if="timeError" name="circle-alert" :size="14" />{{ timeError ? '00:00–23:59' : '24 小时制' }}</span>
        </div>
        <div class="date-options">
          <button type="submit" class="primary" :disabled="!customValid || !timeValid">确定</button>
          <button type="button" @click="close(true)">取消</button>
        </div>
      </form>
      <template v-else>
        <div class="calendar-header">
          <button type="button" aria-label="上个月" :disabled="!canPrevious" @click="shiftMonth(-1)"><UiIcon name="chevron-left" /></button>
          <button class="month-title" type="button" aria-label="输入日期" @click="enterDate()" title="输入指定日期">
            {{ monthTitle }}<UiIcon name="chevron-down" :size="13" />
          </button>
          <button type="button" aria-label="下个月" :disabled="!canNext" @click="shiftMonth(1)"><UiIcon name="chevron-right" /></button>
        </div>
        <div ref="grid" class="calendar-grid" :class="{ 'six-weeks': days.length > 35 }" @keydown="moveDay">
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
          <button type="button" class="time-entry" :class="{ active: time }"
            :aria-label="timeAction" :title="timeAction" @click="enterDate(true)">
            <UiIcon name="clock" :size="15" />{{ time || '时间' }}
          </button>
        </div>
        <QuickTimes v-if="!draft && !completed" class="reschedule" :today="today" :now="now" :time="time"
          @choose="choose($event.dueDate,$event.dueTime)"/>
      </template>
    </AnchoredPopover>
  </div>
</template>

<style scoped>
.reschedule { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin-top: 6px; }
.date-control { display: grid; justify-items: end; min-width: 0; }
.date-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 30px; max-width: 100%; padding: 3px 4px;
  color: var(--muted); white-space: nowrap; font-size: 13px; font-weight: 450;
  font-variant-numeric: tabular-nums;
}
.date-button:focus-visible { outline-offset: 0; }
.date-button.with-icon { padding-inline: 8px; color: var(--brand-ink); }
.date-button.with-icon:enabled:hover { background: var(--hover); }
.date-button.today:not(.with-icon, .overdue) { color: var(--brand-ink); }
.date-button[aria-expanded="true"] { background: var(--soft); box-shadow: inset 0 0 0 1px var(--line); }
.date-button.with-icon[aria-expanded="true"] { background: var(--selection-bg); }
.date-button.overdue { color: var(--danger); font-weight: 550; }
.calendar-header, .custom-date header { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }
.calendar-header button, .custom-date header button { display: grid; place-items: center; width: 30px; height: 29px; padding: 0; }
.calendar-header .month-title {
  display: flex; gap: 4px; width: auto; font-size: 14px; font-weight: 600;
  font-variant-numeric: tabular-nums; padding: 0 8px;
}
.calendar-header .ui-icon { color: var(--muted); }
.calendar-grid {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); place-items: center;
  font-size: 14px; font-variant-numeric: tabular-nums;
}
.calendar-grid small, .calendar-grid button { display: grid; place-items: center; line-height: 1; }
.calendar-grid small { font-size: 12px; color: var(--muted); height: 27px; }
.calendar-grid button {
  width: 28px; height: 28px; padding: 0;
  border: 1px solid transparent; border-radius: 50%;
}
.calendar-grid button.current { border-color: var(--accent); color: var(--accent); font-weight: 650; }
.calendar-grid button.selected { background: var(--accent-fill); color: var(--accent-text); border-color: transparent; font-weight: 650; }
.calendar-grid button:focus-visible { outline-offset: 0; }
.calendar-grid button.selected:focus-visible { outline-color: var(--accent-text); outline-offset: -3px; }
.date-options { display: flex; gap: 10px; }
.date-options button { flex: 1; font-size: 13px; font-weight: 500; padding: 6px 2px; min-height: 35px; }
.date-options button:where(:not(.primary)) { background: var(--subtle); border: 1px solid var(--line); }
.date-options button.active { background: var(--selection-bg); border-color: var(--selection-border); color: var(--selection-fg); font-weight: 600; }
.date-options button:not(.primary):enabled:hover { border-color: var(--control-border); }
/* 两排同为四项时共用列宽，保留右侧时分和左侧「10 分钟后」的空间。 */
.calendar-shortcuts, .reschedule:has(> :nth-child(4)) {
  display: grid; grid-template-columns: 1fr .74fr 1fr 1.08fr; gap: 4px;
}
.calendar-shortcuts {
  padding-top: 10px; margin-top: 10px; border-top: 1px solid var(--line);
}
.calendar-shortcuts button { min-height: 31px; white-space: nowrap; padding-block: 4px; }
.calendar-shortcuts .time-entry {
  display: flex; align-items: center; justify-content: center; gap: 3px;
  padding-inline: 2px; font-variant-numeric: tabular-nums;
}
.custom-date { padding: 2px 6px 6px; }
.custom-date header { margin: 0 0 10px; }
.custom-date header button { color: var(--muted); }
.custom-date strong { font-size: 16px; font-weight: 600; }
.custom-date input:not([type=checkbox]) {
  width: 100%; min-height: 36px; padding: 4px 10px; text-align: left;
  background: var(--field); border: 1px solid var(--outline);
  font-size: 14px; font-variant-numeric: tabular-nums; caret-color: var(--focus);
}
.custom-date input:not([type=checkbox]):focus {
  outline: 2px solid var(--focus); outline-offset: -2px;
}
.time-switch {
  width: 100%; display: flex; align-items: center; gap: 8px; min-height: 35px;
  margin-block: 7px; padding: 4px 1px; font-size: 13px; font-weight: 550; cursor: pointer;
}
.time-switch .switch { margin-left: auto; }
.time-field { position: relative; }
.custom-date .time-field input[type=text] { padding-right: 110px; }
.time-field span {
  position: absolute; inset: 0 10px 0 auto; display: flex; align-items: center;
  gap: 4px; color: var(--muted); font-size: 12px; pointer-events: none;
}
.time-field input[aria-invalid="true"] + span { color: var(--danger); }
.custom-date input[aria-invalid="true"] { border-color: var(--danger); --focus: var(--danger); }
.custom-date p { display: flex; align-items: center; gap: 4px; font-size: 12px; margin: 7px 0; color: var(--danger); }
.custom-date .date-options { margin-top: 14px; }
.custom-date .primary { font-weight: 600; }
@media (prefers-contrast: more) {
  .custom-date input:not([type=checkbox],[aria-invalid=true]), .date-options button { border-color: var(--control-border); }
}
@media (prefers-reduced-motion: no-preference) {
  .date-options button:enabled:active, .calendar-grid button:active, .calendar-header button:enabled:active { transform: scale(.97); }
}
@media (forced-colors: active) {
  .calendar-grid button.selected, .calendar-shortcuts button.active { border-color: Highlight; }
  .calendar-grid button.selected:focus-visible { outline-color: Highlight; }
}
@media (max-height: 510px) {
  .calendar-grid button { width: 26px; height: 26px; }
  .calendar-grid small { height: 23px; }
  .calendar-header { margin-bottom: 3px; }
  .calendar-shortcuts { padding-top: 7px; margin-top: 7px; }
  .calendar-grid.six-weeks button { height: 24px; width: 24px; }
  .calendar-grid.six-weeks small { height: 20px; }
  .six-weeks + .calendar-shortcuts { padding-top: 5px; margin-top: 5px; }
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
    max-height: max(68px, calc(100vh - 130px)); overflow: auto; scrollbar-width: thin;
    padding-inline: 8px;
    scroll-padding-block: 19px 2px;
  }
  .calendar-grid small {
    position: sticky; top: 0; z-index: 1; width: 100%; height: 18px;
    font-size: 12px; background: var(--surface);
  }
  .calendar-grid:has(~ .reschedule) { max-height: max(68px, calc(100vh - 164px)); }
  .calendar-shortcuts, .six-weeks + .calendar-shortcuts { padding-top: 4px; margin: 4px 0 0; }
  .calendar-shortcuts button { min-height: 27px; padding-block: 2px; font-size: 12px; }
  .custom-date { padding: 0; }
  .custom-date header { margin-bottom: 2px; }
  .custom-date input:not([type=checkbox]) { min-height: 28px; padding: 3px 6px; font-size: 13px; }
  .time-switch { margin-block: 1px; min-height: 29px; }
  .custom-date .date-options { margin-top: 4px; }
  .custom-date .date-options button { min-height: 28px; padding-block: 4px; }
}
</style>
