<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from "vue";
import RepeatEditor from "./RepeatEditor.vue";
import { advanceTime, localDay, localTime, nextDay, shortDateLabel, validCalendarDate, validDeadline, type Schedule, type Task } from "./tasks";
import { readReminders, setReminders } from "./reminders";

const props = defineProps<{ task: Task; today: string; now: string; busy: boolean }>();
const emit = defineEmits<{ close: []; save: [schedule: Schedule] }>();
const dialog = ref<HTMLDialogElement>();
const original = props.task.schedule;
const repeat = shallowRef(original?.repeat);
const plan = ref(original?.planDate ?? "");
const before = ref<number | "">(original?.remindBefore ?? 0);
const follow = ref(original?.waitingUntil?.replace(" ", "T") ?? "");
const followMinute = computed(() => follow.value.replace("T", " "));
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
    if (followMinute.value !== original?.waitingUntil && followMinute.value <= props.today + " " + props.now) {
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
function submit() {
  if (props.busy || updating.value || error.value) return;
  const current = new Date();
  if (follow.value && followMinute.value !== original?.waitingUntil &&
      followMinute.value <= localDay(current) + " " + localTime(current)) {
    warning.value = "跟进时间已过，请重新选择。";
    return;
  }
  const schedule: Schedule = {};
  if (repeat.value) schedule.repeat = repeat.value;
  if (plan.value) schedule.planDate = plan.value;
  if (before.value) schedule.remindBefore = before.value;
  if (follow.value) schedule.waitingUntil = followMinute.value;
  else if (original?.focusDate === props.today) schedule.focusDate = props.today;
  emit("save", schedule);
}
onMounted(async () => {
  dialog.value?.showModal();
  try { enabled.value = await readReminders(); }
  catch { warning.value = "无法读取提醒开关，请检查应用设置。"; }
});
</script>

<template>
  <dialog ref="dialog" aria-labelledby="schedule-heading" @cancel.prevent="!updating && emit('close')" @keydown.stop>
    <form @submit.prevent="submit">
      <h2 id="schedule-heading">安排任务</h2>
      <p class="subject">{{ task.title }}</p>
      <div class="fields inset-scroll">
        <section>
          <label for="plan-date">计划执行</label>
          <input id="plan-date" type="date" v-model="plan" min="0001-01-01" max="9999-12-31">
          <div class="presets">
            <button type="button" @click="plan=today">今天</button>
            <button type="button" @click="plan=nextDay(today)">明天</button>
            <button type="button" @click="plan=''">清除计划</button>
          </div>
          <p>截止日期保持不变 · {{ shortDateLabel(task.dueDate, today, true, task.dueTime) }}</p>
        </section>
        <section v-if="task.dueTime">
          <label for="before">提前提醒（分钟）</label>
          <input id="before" v-model.number="before" type="number" min="0" max="10080" step="1" required>
          <div class="presets">
            <button v-for="m in [0,15,30,60]" :key="m" type="button" :aria-pressed="before===m" @click="before=m">{{ m ? m+' 分' : '到期' }}</button>
          </div>
          <p v-if="reminder && !error">{{ reminder }} 提醒{{ reminder < today+' '+now ? ' · 提醒时间已过' : '' }}</p>
        </section>
        <p v-else>在清单中点日期设置截止时分后，可选择提前提醒。</p>
        <section>
          <label for="follow">等待跟进</label>
          <input id="follow" v-model="follow" type="datetime-local" min="0001-01-01T00:00" max="9999-12-31T23:59">
          <div class="presets">
            <button type="button" @click="follow=nextDay(today)+'T09:00'">明早 9 点</button>
            <button type="button" @click="follow=''">结束等待</button>
          </div>
          <p v-if="follow">等待期间暂离今日清单和悬浮窗{{ original?.focusDate===today ? '，同时取消今日重点' : '' }}。到时自动回到今天。</p>
          <p v-if="follow && reminder && followMinute>=reminder" class="warn">跟进时间不早于原提醒，届时只提醒跟进。</p>
        </section>
        <RepeatEditor v-model="repeat" :due-date="task.dueDate" />
        <div v-if="enabled===false && (follow || reminder)" class="enable">
          <span>应用提醒已关闭</span>
          <button type="button" :disabled="updating" @click="enable">开启全部提醒</button>
        </div>
        <p v-if="warning" role="alert">{{ warning }}</p>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <footer>
        <button type="button" :disabled="busy || updating" @click="emit('close')">取消</button>
        <button class="primary" :disabled="busy || updating || !!error">保存安排</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--outline); border-radius: 18px; background: var(--surface); color: var(--text);
  width: min(338px, 94vw); padding: 0; box-shadow: var(--shadow); max-height: 96vh; }
dialog::backdrop { background: rgb(10 15 25 / .32); }
form { padding: 14px; max-height: calc(100vh - var(--title-inset, 0px) - 18px); display: flex; flex-direction: column; gap: 6px; }
h2 { font-size: 17px; margin: 0; }
p { font-size: 12px; color: var(--muted); margin: 0; line-height: 1.45; }
.subject { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; flex-shrink: 0; }
.fields { min-height: 34px; display: flex; flex-direction: column; gap: 9px; }
section { display: grid; grid-template-columns: auto minmax(0,1fr); column-gap: 8px; row-gap: 6px; align-items: center;
  border-top: 1px solid var(--line); padding-top: 8px; }
label { font-size: 13px; font-weight: 550; }
input { background: var(--field); border: 1px solid var(--outline); width: 100%; padding: 4px 6px; min-height: 30px; font-size: 13px; }
#follow, section p, .presets { grid-column: 1/-1; }
.presets, footer, .enable { display: flex; gap: 6px; align-items: center; font-size: 12px; }
.presets button, footer button, .enable button { min-height: 29px; flex: 1; padding: 4px; }
button:not(.primary) { background: var(--soft); }
.presets [aria-pressed=true], .enable button { background: var(--selection-bg); color: var(--selection-fg); }
.warn, .enable { color: var(--warning); }
[role=alert] { color: var(--danger); }
footer button { min-height: 33px; font-size: 14px; }
@media (max-height: 220px) {
  form { padding: 8px 11px; gap: 3px; }
  h2, .subject { display: none; }
}
</style>
