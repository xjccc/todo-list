<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { readCenter, saveQuietHours, type CenterState, type QuietHours, type QuietPeriod } from "./reminders";
import { validClockTime } from "./tasks";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ state?: CenterState | null; readFailed?: boolean }>();
const emit = defineEmits<{ changed: []; busy: [busy: boolean] }>();
const periods = { lunch: "午休", night: "夜间" } as const;
const timeFields = { start: "开始", end: "结束" } as const;
// Some webviews emit change for every digit of a time input. Keep partial
// edits across polling and commit only once the field has lost focus.
const times = ref<Record<string, string>>({});
const snapshot = shallowRef<CenterState | null>(null);
const busy = ref(false);
const issue = ref("");
const readIssue = ref("");
const reading = ref(false);
const writeDisabled = computed(() => busy.value || !!readIssue.value || !snapshot.value);
const open = ref(false);
const pause = computed(() => {
  const until = snapshot.value?.hours.pauseUntil;
  if (!until || !snapshot.value || until <= snapshot.value.now) return "";
  return until.slice(0, 10) === snapshot.value.now.slice(0, 10) ? until.slice(11) : "明天 " + until.slice(11);
});
const summary = computed(() => {
  if (readIssue.value) return "状态未知";
  const data = snapshot.value;
  if (!data) return "午休、夜间与会议";
  if (pause.value) return "暂停至 " + pause.value;
  if (data.muted) return data.hours.passHigh ? "仅高优先级" : "静音中";
  return data.hours.lunch.enabled || data.hours.night.enabled ? "已设时段" : "未开启";
});
let timer: number | undefined;
let request = 0;
function accept(data: CenterState) {
  snapshot.value = data;
  readIssue.value = "";
}
function markUnknown() {
  // The last settings snapshot is only a reference until a fresh read succeeds.
  readIssue.value = "暂时无法读取免打扰设置，请重新读取后再修改。";
  times.value = {};
}
watch([() => props.state, () => props.readFailed], ([data, failed]) => {
  if (busy.value) return;
  if (failed || data) {
    request++;
    reading.value = false;
    if (failed) markUnknown();
    else if (data) accept(data);
  }
}, { immediate: true });

async function refresh() {
  const current = ++request;
  reading.value = true;
  try {
    const data = await readCenter(false);
    if (current !== request) return false;
    accept(data);
    return true;
  } catch {
    if (current === request) markUnknown();
    return false;
  } finally {
    if (current === request) reading.value = false;
  }
}

async function retryRead() {
  if (busy.value || reading.value) return;
  if (await refresh()) emit("changed");
}

function toggle(event: Event) {
  open.value = (event.target as HTMLDetailsElement).open;
  window.clearInterval(timer);
  if (!open.value || props.state !== undefined) return;
  // A pending save owns its confirmation read even when the panel reopens.
  if (!busy.value) {
    issue.value = "";
    void refresh();
  }
  timer = window.setInterval(() => { if (!busy.value) void refresh(); }, 30000);
}

onBeforeUnmount(() => { request++; window.clearInterval(timer); });

async function save(change: Partial<QuietHours>, minutes?: number) {
  if (!snapshot.value || writeDisabled.value) return;
  issue.value = "";
  request++;
  busy.value = true;
  emit("busy", true);
  try {
    await saveQuietHours({ ...snapshot.value.hours, ...change }, minutes);
  } catch (error) {
    issue.value = String(error);
  } finally {
    // Also re-read on a lost IPC response instead of replaying a timed pause.
    await refresh();
    busy.value = false;
    emit("busy", false);
    emit("changed");
  }
}

function periodChange(name: keyof typeof periods, field: keyof QuietPeriod, event: Event) {
  const source = event.target as HTMLInputElement;
  const current = snapshot.value?.hours[name];
  if (!current || writeDisabled.value) return;
  const value = field === "enabled" ? source.checked : source.value;
  const next = { ...current, [field]: value };
  if (field === "enabled") source.checked = current.enabled;
  else {
    delete times.value[name+field];
    source.value = current[field];
  }
  if (!validClockTime(next.start) || !validClockTime(next.end) || next.start === next.end) {
    issue.value = "请设置不同的开始和结束时间";
    return;
  }
  if (current[field] !== value) void save({ [name]: next });
}
</script>

<template>
  <details class="quiet" @toggle="toggle">
    <summary>
      <UiIcon name="clock" :size="16" />免打扰
      <span>{{ summary }}</span>
      <UiIcon :name="open ? 'chevron-down' : 'chevron-right'" :size="14" />
    </summary>
    <div v-if="snapshot" class="options">
      <div v-for="(label,key) in periods" :key="key" class="period">
        <label class="checklabel">
          <input type="checkbox" class="switch" :aria-label="label+'免打扰'"
            :checked="snapshot.hours[key].enabled" :disabled="writeDisabled" @change="periodChange(key,'enabled',$event)">
          {{ label }}
        </label>
        <template v-for="(caption,field) in timeFields" :key="field">
          <span v-if="field==='end'">至</span>
          <input type="time" :aria-label="label+caption" :value="times[key+field] ?? snapshot.hours[key][field]"
            :readonly="writeDisabled" :disabled="!!readIssue" @input="times[key+field]=($event.target as HTMLInputElement).value"
            @blur="periodChange(key,field,$event)" @keydown.enter.prevent="($event.target as HTMLInputElement).blur()">
        </template>
      </div>
      <label class="checklabel">
        <input type="checkbox" class="switch" :checked="snapshot.hours.passHigh" :disabled="writeDisabled"
          @change="($event.target as HTMLInputElement).checked = snapshot.hours.passHigh; save({passHigh: !snapshot.hours.passHigh})">
        允许高优先级任务提醒
      </label>
      <div class="pause" role="group" aria-label="临时免打扰">
        <span>会议</span>
        <button v-if="pause" type="button" :disabled="writeDisabled" @click="save({}, 0)">结束临时免打扰</button>
        <template v-else>
          <button v-for="duration in [30,60,120]" :key="duration" type="button" :disabled="writeDisabled"
            @click="save({},duration)">{{ duration === 30 ? "30 分钟" : duration / 60 + " 小时" }}</button>
        </template>
      </div>
      <p class="muted">每天按时段静音，按回车或移开焦点保存时间。会议仅本次。静音期间可在提醒中心处理，结束后按顺序补发最近 24 小时内尚未确认的提醒。</p>
    </div>
    <p v-if="readIssue" class="panel-error" role="alert">
      {{ readIssue }}
      <button type="button" :disabled="busy || reading" @click="retryRead">重新读取免打扰设置</button>
    </p>
    <p v-if="issue" class="panel-error" role="alert">{{ issue }}</p>
  </details>
</template>

<style scoped>
.quiet { border-block: 1px solid var(--line); font-size: 13px; }
summary, .pause, .period { display: flex; align-items: center; gap: 5px; }
summary { min-height: 36px; cursor: pointer; font-weight: 600; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary svg { color: var(--muted); }
summary span { margin-left: auto; color: var(--muted); font-size: 12px; font-weight: 400; }
.options { display: grid; gap: 9px; padding: 5px 1px 10px; }
.period { display: grid; grid-template-columns: auto minmax(0,1fr) auto minmax(0,1fr); }
.period label { gap: 5px; }
.period input[type=time] {
  min-width: 0; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums;
  padding: 5px 1px; border: 1px solid var(--outline); background: var(--field);
}
.period input::-webkit-calendar-picker-indicator { display: none; }
.pause button { flex: 1; font-size: 13px; color: var(--brand-ink); padding: 5px 2px; }
.pause button:not(:hover) { background: var(--subtle); }
.muted, .panel-error { font-size: 12px; margin: 0; }
</style>
