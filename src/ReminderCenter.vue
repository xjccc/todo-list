<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { answerCenter, readCenter, setReminders, type CenterState, type ReminderAction, type ReminderEntry } from "./reminders";
import type { Task } from "./tasks";
import { taskIcon } from "./intent";
import QuietHours from "./QuietHours.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ tasks: Task[]; today: string; now: string; snoozes: Map<string,string> }>();
const emit = defineEmits<{ close: []; openTask: [task: Task] }>();
const dialog = ref<HTMLDialogElement>();
const state = shallowRef<CenterState | null>(null);
const issue = ref("");
const readFailed = ref(false);
const saving = ref(false);
const quietBusy = ref(false);
const busy = computed(() => saving.value || quietBusy.value);
const groups = computed(() => {
  const entries = state.value?.entries ?? [];
  const now = state.value?.now ?? props.today + " " + props.now;
  return [
    { name: "待处理", entries: entries.filter(e => e.fireAt === now) },
    { name: "已错过", entries: entries.filter(e => e.fireAt < now) },
    { name: "稍后提醒", entries: entries.filter(e => e.fireAt > now) },
  ].filter(group => group.entries.length);
});
const paused = computed(() => state.value?.enabled === false
  ? props.tasks.filter(t => !t.completed && (props.snoozes.get(t.id) ?? "") > (state.value?.now ?? ""))
  : []);
let timer: number | undefined;
let generation = 0;
let closed = false;

function timeLabel(time: string) {
  return time.slice(0,10) === props.today ? time.slice(11) : time.slice(5).replace("-", "/");
}

async function refresh() {
  if (closed || busy.value) return;
  const request = ++generation;
  try {
    const data = await readCenter(true);
    if (generation !== request) return;
    state.value = data;
    readFailed.value = false;
  } catch {
    if (generation === request) readFailed.value = true;
  }
}

function onQuietBusy(value: boolean) {
  if (value) generation++; // Ignore a listing read that started before a settings write.
  quietBusy.value = value;
}

function close() {
  if (busy.value) return;
  dialog.value?.close();
  emit("close");
}

function open(task: Task) {
  if (busy.value) return;
  dialog.value?.close();
  emit("openTask", task);
}

async function save(write: () => Promise<void>) {
  if (busy.value) return;
  generation++;
  saving.value = true;
  issue.value = "";
  try {
    await write();
  } catch (error) {
    issue.value = String(error);
  } finally {
    saving.value = false;
    await refresh();
  }
}

function act(entry: ReminderEntry, action: ReminderAction, event: MouseEvent) {
  // A rapid second click must not acknowledge the next item in the list.
  if (event.detail > 1 || readFailed.value) return;
  void save(() => answerCenter(entry.token, action));
}

onMounted(() => {
  dialog.value?.showModal();
  void refresh();
  window.addEventListener("focus", refresh);
  timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
});
watch(() => [props.tasks, props.snoozes, props.now, props.today], refresh);
onBeforeUnmount(() => {
  closed = true;
  generation++;
  window.clearInterval(timer);
  window.removeEventListener("focus", refresh);
  dialog.value?.close();
});
</script>

<template>
  <dialog ref="dialog" class="center" aria-labelledby="center-title" @cancel.prevent="close"
    @keydown.stop="event => { if (event.repeat && ['Enter',' '].includes(event.key)) event.preventDefault(); }">
    <header>
      <UiIcon name="bell" :size="19" />
      <h2 id="center-title">提醒中心</h2>
      <button type="button" aria-label="关闭提醒中心" autofocus :disabled="busy" @click="close"><UiIcon name="x" /></button>
    </header>
    <div class="body">
      <QuietHours :state="state" :read-failed="readFailed" @changed="refresh" @busy="onQuietBusy" />
      <p v-if="readFailed" role="alert" class="panel-error">无法读取提醒。<button type="button" @click="refresh">重新读取</button></p>
      <p v-if="issue" role="alert" class="panel-error">{{ issue }}</p>
      <template v-if="state">
        <template v-if="!state.enabled">
          <div class="empty">
            <strong>到期提醒已关闭</strong>
            <p>开启后，所有设有时间的待办都会按设置提醒。</p>
            <button type="button" class="primary" :disabled="busy || readFailed" @click="save(() => setReminders(true))">开启全部提醒</button>
          </div>
          <section v-if="paused.length">
            <h3>暂停中的稍后提醒</h3>
            <button v-for="task in paused" :key="task.id" type="button" class="entry"
              :disabled="busy" @click="open(task)">{{ task.title }} · {{ timeLabel(snoozes.get(task.id)!) }}</button>
          </section>
        </template>
        <template v-else>
          <p v-if="state.muted" class="note">{{ state.hours.passHigh ? "免打扰中，仅高优先级任务弹窗" : "免打扰中，提醒已静音" }}</p>
          <div v-if="!groups.length" class="empty">
            <UiIcon name="check" :size="27" />
            <strong>没有待处理的提醒</strong>
          </div>
          <section v-for="group in groups" :key="group.name">
            <h3>{{ group.name }} <span>{{ group.entries.length }}</span></h3>
            <article v-for="entry in group.entries" :key="entry.token" :aria-label="entry.task.title">
              <button class="entry" type="button" :disabled="busy || readFailed" :title="entry.task.title"
                :aria-label="'查看安排：'+entry.task.title" @click="open(entry.task)">
                <UiIcon :name="entry.followUp ? 'follow' : taskIcon(entry.task) ?? 'bell'" :size="17" />
                <span>{{ entry.task.title }}</span>
                <time :datetime="entry.fireAt">{{ entry.followUp ? '跟进 ' : '' }}{{ timeLabel(entry.fireAt) }}</time>
                <UiIcon name="chevron-right" :size="13" />
              </button>
              <p v-if="entry.task.schedule?.hint" class="hint">{{ entry.task.schedule.hint }}</p>
              <div class="buttons">
                <button type="button" :disabled="busy || readFailed" @click="act(entry,'dismiss',$event)">
                  {{ entry.fireAt > state.now ? '取消稍后提醒' : '知道了' }}
                </button>
                <button v-if="entry.fireAt <= state.now" type="button" :disabled="busy || readFailed"
                  @click="act(entry,'snooze',$event)">稍后再提醒</button>
                <button type="button" :disabled="busy || readFailed" @click="act(entry,'complete',$event)">完成</button>
              </div>
            </article>
          </section>
          <p class="footer">显示本次开启后最近 24 小时内未确认的提醒，以及已推迟的提醒。点标题可调整安排。</p>
        </template>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
.center { width: min(410px,calc(100% - 18px)); padding: 0; color: var(--text); background: var(--surface); border: 1px solid var(--outline); border-radius: 18px; box-shadow: var(--shadow); }
.center[open] { display: flex; flex-direction: column; max-height: calc(100% - 28px); }
.center::backdrop { background: rgb(9 23 43 / .32); }
header, .entry, .buttons { display: flex; align-items: center; gap: 7px; }
header { padding: 10px 12px 7px 15px; color: var(--brand-ink); }
header button { width: 30px; height: 30px; display: grid; place-items: center; }
h2 { flex: 1; font-size: 17px; font-weight: 620; color: var(--text); }
h2, h3, p { margin: 0; }
h3 { color: var(--muted); font-size: 13px; font-weight: 540; margin-top: 14px; }
h3 span { font-variant-numeric: tabular-nums; }
.body { padding: 0 13px 14px; overflow-y: auto; scrollbar-width: thin; }
.note, .hint, .footer { color: var(--muted); font-size: 12px; line-height: 1.5; }
.note, .footer, .panel-error { margin-top: 10px; }
article { margin-top: 7px; padding: 6px 7px 8px; border: 1px solid var(--line); border-radius: 12px; background: var(--field); }
.entry { width: 100%; padding: 5px 3px; text-align: start; overflow-wrap: anywhere; font-size: 14px; }
.entry svg { flex: none; color: var(--brand-ink); }
.entry span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.entry time { font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--muted); }
.hint { padding: 0 3px 3px; overflow-wrap: anywhere; }
.buttons { gap: 6px; margin-top: 5px; }
.buttons button { flex: 1; background: var(--soft); color: var(--muted); min-height: 29px; padding: 3px; font-size: 12px; }
.buttons button:last-child { background: var(--brand-soft); color: var(--brand-ink); font-weight: 600; }
.buttons button:hover { background: var(--hover); }
.empty { display: grid; justify-items: center; text-align: center; gap: 8px; padding: 23px 8px; color: var(--muted); font-size: 13px; }
.empty strong { color: var(--text); font-size: 15px; font-weight: 550; }
.empty svg { color: var(--brand-ink); }
</style>
