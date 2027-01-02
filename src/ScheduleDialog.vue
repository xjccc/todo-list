<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import TaskDetails, {detailDraft, toDetails} from "./TaskDetails.vue";
import RepeatEditor from "./RepeatEditor.vue";
import UiIcon from "./UiIcon.vue";
import { suggestedLead } from "./intent";
import { advanceTime, localDay, localTime, nextDay, shortDateLabel, validCalendarDate, validDeadline, type Schedule, type Task } from "./tasks";
import { readReminders, setReminders } from "./reminders";

const props = defineProps<{ task: Task; today: string; now: string; busy: boolean; pending: boolean; conflict: string }>();
const emit = defineEmits<{ close: []; save: [schedule: Schedule]; reload: [] }>();
const dialog = ref<HTMLDialogElement>();
const original = props.task.schedule;
const details = ref(detailDraft(original));
const repeat = shallowRef(original?.repeat);
const plan = ref(original?.planDate ?? "");
const before = ref<number | "">(original?.remindBefore ?? 0);
const follow = ref(original?.waitingUntil?.replace(" ", "T") ?? "");
const followMinute = computed(() => follow.value.replace("T", " "));
const tomorrow = computed(() => nextDay(props.today));
const nowMinute = computed(() => props.today + " " + props.now);
const suggestion = computed(() => {
  const { title, dueDate, dueTime } = props.task;
  return suggestedLead(title, dueDate, dueTime, props.today, props.now);
});
const reminderOptions = computed(() => {
  const minutes = suggestion.value;
  return minutes && minutes < 15 ? [0, minutes, 15, 30, 60] : [0, 15, 30, 60];
});
const reminder = computed(() => {
  const { dueDate, dueTime } = props.task;
  if (!dueDate || !dueTime || !Number.isInteger(before.value)) return "";
  return advanceTime(dueDate, dueTime, Number(before.value));
});
const error = computed(() => {
  if (plan.value && !validCalendarDate(plan.value)) return "计划日期无效";
  if (before.value === "" || !Number.isInteger(before.value) || before.value < 0 || before.value > 10080) {
    return "提前量为 0 至 10080 分钟的整数";
  }
  if (before.value && !reminder.value) return "提醒时间超出日期范围";
  if (follow.value) {
    const [day, time] = followMinute.value.split(" ");
    if (!time || !validDeadline(day, time)) return "跟进时间无效";
    if (followMinute.value !== original?.waitingUntil && followMinute.value <= nowMinute.value) {
      return "请选择将来的跟进时间";
    }
  }
  return "";
});
const enabled = ref<boolean | null>(null);
const updating = ref(false);
const warning = ref("");
async function enable() {
  updating.value = true;
  try {
    await setReminders(true);
    enabled.value = true;
    warning.value = "";
  } catch { warning.value = "未能开启提醒，请到应用设置重试。"; }
  finally { updating.value = false; }
}
function unchanged() {
  const rule = repeat.value;
  const previous = original?.repeat;
  return JSON.stringify(toDetails(details.value)) === JSON.stringify(toDetails(detailDraft(original)))
    && plan.value === (original?.planDate ?? "")
    && before.value === (original?.remindBefore ?? 0)
    && followMinute.value === (original?.waitingUntil ?? "")
    && rule?.kind === previous?.kind && rule?.until === previous?.until
    && rule?.day === previous?.day && rule?.every === previous?.every
    && rule?.weekdays?.slice().sort().join() === previous?.weekdays?.slice().sort().join();
}
function submit() {
  if (props.busy || props.pending || props.conflict || updating.value || error.value) return;
  if (unchanged()) {
    emit("close");
    return;
  }
  const current = new Date();
  if (follow.value && followMinute.value !== original?.waitingUntil &&
      followMinute.value <= localDay(current) + " " + localTime(current)) {
    warning.value = "跟进时间已过，请重新选择。";
    return;
  }
  const schedule: Schedule = toDetails(details.value);
  if (repeat.value) schedule.repeat = repeat.value;
  if (plan.value) schedule.planDate = plan.value;
  if (before.value) schedule.remindBefore = before.value;
  if (follow.value) schedule.waitingUntil = followMinute.value;
  else if (original?.focusDate === props.today) schedule.focusDate = props.today;
  emit("save", schedule);
}
// Keep the draft mounted. While the original receipt is pending the main
// window owns retry, including when an earlier reply was lost.
watch(() => props.pending, pending => {
  if (pending) dialog.value?.close();
  else dialog.value?.showModal();
}, { flush: "post" });
onMounted(async () => {
  if (!props.pending) dialog.value?.showModal();
  try { enabled.value = await readReminders(); }
  catch { warning.value = "无法读取提醒开关，请检查应用设置。"; }
});
</script>

<template>
  <dialog ref="dialog" aria-labelledby="schedule-heading" aria-describedby="schedule-subject"
    @cancel.prevent="!busy && !pending && !updating && !conflict && emit('close')" @keydown.stop>
    <form @submit.prevent="submit">
      <header>
        <h2 id="schedule-heading">安排任务</h2>
        <span class="deadline">
          <UiIcon name="clock" :size="14" />
          {{ task.dueDate ? shortDateLabel(task.dueDate, today, true, task.dueTime) + ' 截止' : '无截止日期' }}
        </span>
        <p id="schedule-subject" :title="task.title">{{ task.title }}</p>
      </header>
      <div class="fields inset-scroll">
        <TaskDetails v-if="original?.checklist?.length" v-model="details"/>
        <section>
          <label for="plan-date"><UiIcon name="calendar-check" :size="16" />计划执行</label>
          <input id="plan-date" type="date" v-model="plan" min="0001-01-01" max="9999-12-31">
          <div class="presets" role="group" aria-label="快捷计划">
            <button type="button" :aria-pressed="plan===today" @click="plan=today">今天</button>
            <button type="button" :aria-pressed="plan===tomorrow" @click="plan=tomorrow">明天</button>
            <button v-if="plan" type="button" class="clear" @click="plan=''">清除计划</button>
          </div>
        </section>
        <section v-if="task.dueTime">
          <label for="before"><UiIcon name="bell" :size="16" />提前提醒<span class="sr-only">（分钟）</span></label>
          <div class="minutes">
            <input id="before" v-model.number="before" type="number" min="0" max="10080" step="1" required>
            <span aria-hidden="true">分钟</span>
          </div>
          <div class="presets lead" role="group" aria-label="快捷提醒">
            <button v-for="minutes in reminderOptions" :key="minutes" type="button"
              :title="minutes === suggestion ? '建议提前 ' + minutes + ' 分钟' : undefined"
              :aria-pressed="before === minutes" @click="before=minutes">
              <UiIcon v-if="minutes === suggestion" name="sparkles" :size="13" />
              {{ minutes ? minutes + ' 分' : '到期' }}
            </button>
          </div>
          <p v-if="reminder && (before || reminder < nowMinute)" :class="{warn:reminder < nowMinute}">
            {{ shortDateLabel(reminder.slice(0,10), today, true, reminder.slice(11)) }} 提醒{{ reminder < nowMinute ? ' · 提醒时间已过' : '' }}
          </p>
        </section>
        <section v-else>
          <span class="topic"><UiIcon name="bell" :size="16" />提前提醒</span>
          <span class="unavailable">先在清单设置截止时间</span>
        </section>
        <section>
          <label for="follow"><UiIcon name="follow" :size="16" />等待跟进</label>
          <input id="follow" v-model="follow" type="datetime-local" min="0001-01-01T00:00" max="9999-12-31T23:59">
          <div class="presets" role="group" aria-label="快捷跟进">
            <button type="button" :aria-pressed="follow===tomorrow+'T09:00'" @click="follow=tomorrow+'T09:00'">明早 9 点</button>
            <button v-if="follow" type="button" class="clear" @click="follow=''">结束等待</button>
          </div>
          <p v-if="followMinute > nowMinute">等待期间从今天和悬浮窗隐藏{{ original?.focusDate===today ? '，并取消今日重点' : '' }}，到时自动返回。</p>
          <p v-if="follow && reminder && followMinute>=reminder" class="warn">跟进时间不早于原提醒，只提醒跟进。</p>
        </section>
        <TaskDetails v-if="!original?.checklist?.length" v-model="details"/>
        <RepeatEditor v-model="repeat" :due-date="task.dueDate" />
        <div v-if="enabled===false && (follow || reminder)" class="enable">
          <span>应用提醒已关闭</span>
          <button type="button" :disabled="updating || busy" @click="enable">开启全部提醒</button>
        </div>
        <p v-if="warning" role="alert">{{ warning }}</p>
      </div>
      <p v-if="conflict" role="alert">{{ conflict }}请先复制要保留的修改。</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <footer>
        <button type="button" :disabled="busy || updating" @click="emit('close')">{{ conflict ? '放弃草稿' : '取消' }}</button>
        <button v-if="conflict" type="button" class="primary" :disabled="busy || updating" @click="emit('reload')">放弃并重读</button>
        <button v-else class="primary" :disabled="busy || updating || !!error">保存安排</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(366px, calc(100vw - 16px)); max-width: none; max-height: none; padding: 0;
  background: var(--surface); color: var(--text); border: 1px solid var(--outline);
  border-radius: var(--radius-panel); box-shadow: var(--shadow);
}
form {
  display: flex; flex-direction: column; max-height: calc(100vh - var(--title-inset, 0px) - 18px);
  padding: 14px 16px;
}
header, section { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 5px 10px; }
header { padding-bottom: 10px; }
h2 { margin: 0; font-size: 17px; }
.deadline, .minutes, .unavailable {
  display: flex; align-items: center; justify-content: flex-end; gap: 5px;
  color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums;
}
p { grid-column: 1/-1; margin: 0; color: var(--muted); font-size: 12px; line-height: 1.45; }
#schedule-subject {
  font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow-wrap: anywhere; overflow: hidden;
}
.fields {
  min-height: 0; border-block: 1px solid var(--hairline); padding-inline: 3px;
  margin-inline-start: -3px; scroll-padding-block: 8px;
}
section { padding-block: 9px; }
.fields > section:not(:first-child), .enable { border-top: 1px solid var(--hairline); }
.fields :deep(section label), .topic {
  display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600;
}
.fields :deep(label .ui-icon), .topic .ui-icon { color: var(--muted); }
.fields :deep(input:not([type=checkbox])) {
  width: 100%; min-width: 0; min-height: 32px; padding: 4px 7px; color: var(--text);
  border: 1px solid var(--outline); background: var(--field); font-size: 13px; font-variant-numeric: tabular-nums;
}
.fields :deep(:focus-visible) { outline-offset: 0; }
#before { width: 80px; }
.presets { grid-column: 1/-1; }
.presets, .enable, footer { display: flex; align-items: center; gap: 6px; }
.presets button, .enable button {
  padding: 3px 7px; min-height: 27px; font-size: 12px; font-weight: 550; color: var(--brand-ink);
}
.presets button { flex: 1; }
.lead { gap: 4px; }
.lead button {
  display: flex; justify-content: center; align-items: center; gap: 2px; padding-inline: 1px; white-space: nowrap;
}
.lead .ui-icon { color: var(--brand-ink); }
.presets [aria-pressed="false"]:not(:hover) { color: var(--muted); background: var(--subtle); }
.presets [aria-pressed="true"] {
  color: var(--selection-fg); background: var(--selection-bg); font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--selection-border);
}
.enable button:not(:hover) { background: var(--subtle); }
button.clear { color: var(--muted); }
.warn, .enable { color: var(--warning); }
.enable { padding-block: 7px; justify-content: space-between; font-size: 12px; }
[role=alert] { color: var(--danger); padding-top: 6px; }
footer { gap: 9px; padding-top: 10px; }
footer button { min-height: 35px; flex: 1; font-size: 13px; }
footer button:first-child { flex: .62; }
footer button:first-child:not(:hover) { background: var(--soft); }
@media (max-height: 480px) {
  form { padding-block: 11px; }
  header { padding-bottom: 7px; }
  section { row-gap: 4px; padding-block: 7px; }
  footer { padding-top: 8px; }
}
@media (max-width: 340px) {
  form { padding-inline: 13px; }
}
@media (max-height: 280px) {
  #schedule-subject { -webkit-line-clamp: 1; }
}
@media (max-height: 235px) {
  form { padding-block: 7px; }
  header { display: none; }
}
@media (forced-colors: active) {
  .presets [aria-pressed="true"]:not(:focus-visible) { outline: 1px solid Highlight; outline-offset: -1px; }
}
</style>
