<script setup lang="ts">
import { computed } from "vue";
import type { Repeat } from "./tasks";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ dueDate: string | null }>();
const repeat = defineModel<Repeat>();
const labels: Record<Repeat["kind"], string> = {
  daily: "每天",
  workdays: "工作日（周一至周五）",
  weekly: "每周指定星期",
  monthly: "每月指定日期",
  monthEnd: "每月最后一天",
  interval: "每隔几天",
  afterCompletion: "完成后间隔几天",
};
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const kind = computed({
  get: () => repeat.value?.kind ?? "",
  set(value: Repeat["kind"] | "") {
    if (!value || !props.dueDate) {
      repeat.value = undefined;
      return;
    }
    // Changing cadence must not retain fields belonging to another rule.
    const next: Repeat = { kind: value };
    if (repeat.value?.until) next.until = repeat.value.until;
    if (value === "weekly") next.weekdays = [new Date(props.dueDate).getUTCDay() || 7];
    if (value === "monthly") next.day = Number(props.dueDate.slice(-2));
    if (value === "interval" || value === "afterCompletion") next.every = 1;
    repeat.value = next;
  },
});

function toggleDay(day: number) {
  const rule = repeat.value;
  if (rule?.kind !== "weekly") return;
  const selected = new Set(rule.weekdays);
  if (selected.has(day)) {
    if (selected.size === 1) return;
    selected.delete(day);
  } else selected.add(day);
  repeat.value = { ...rule, weekdays: [...selected].sort((a, b) => a - b) };
}

function updateNumber(event: Event, field: "day" | "every") {
  const input = event.target;
  if (!repeat.value || !(input instanceof HTMLInputElement)) return;
  repeat.value = { ...repeat.value, [field]: input.value ? input.valueAsNumber : undefined };
}

function setUntil(event: Event) {
  const input = event.target;
  if (!repeat.value || !(input instanceof HTMLInputElement)) return;
  repeat.value = { ...repeat.value, until: input.value || undefined };
}
</script>

<template>
  <section class="repeat-editor">
    <label for="repeat-kind"><UiIcon name="repeat" :size="16" />重复</label>
    <select id="repeat-kind" v-model="kind" :disabled="!dueDate">
      <option value="">{{ dueDate ? '不重复' : '先设置截止日期' }}</option>
      <option v-for="(label,value) in labels" :key="value" :value="value">{{ label }}</option>
    </select>
    <template v-if="dueDate && repeat">
      <div v-if="kind==='weekly'" class="week" role="group" aria-label="每周重复日期">
        <button v-for="(label,index) in weekdays" :key="label" type="button" :aria-label="'周' + label"
          :aria-pressed="repeat.weekdays?.includes(index+1)"
          :aria-disabled="repeat.weekdays?.length===1 && repeat.weekdays[0]===index+1"
          @click="toggleDay(index+1)">{{ label }}</button>
      </div>
      <template v-if="kind==='monthly'">
        <label for="repeat-day">每月几号</label>
        <input id="repeat-day" type="number" min="1" max="31" step="1" required
          :value="repeat.day" @input="updateNumber($event,'day')">
        <p v-if="repeat.day && repeat.day > 28">月份较短时，按当月最后一天安排。</p>
      </template>
      <template v-if="kind==='interval' || kind==='afterCompletion'">
        <label for="repeat-every">间隔天数</label>
        <input id="repeat-every" type="number" min="1" max="365" step="1" required
          :value="repeat.every" @input="updateNumber($event,'every')">
        <p>从{{ kind==='interval' ? '截止日' : '完成日' }}起算，可填 1–365 天。</p>
      </template>
      <label for="repeat-until">结束日期</label>
      <input id="repeat-until" type="date" :min="dueDate" max="9999-12-31"
        :value="repeat.until" @input="setUntil">
      <div class="repeat-end">
        <p>{{ repeat.until ? '含结束当天' : '留空则持续重复' }}</p>
        <button type="button" @click="kind=''">停止重复</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.repeat-editor select:disabled { opacity: 1; color: var(--muted); }
/* Reserve the same icon, gap and four-character label as the date rows. */
.repeat-editor label:first-child { min-width: calc(22px + 4em); }
.repeat-editor label:not(:first-child) { padding-left: 22px; font-weight: 500; color: var(--muted); }
p { margin: 0; font-size: 12px; line-height: 1.45; color: var(--muted); }
p, .week, .repeat-end { grid-column: 1/-1; }
.week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; padding-block: 2px; }
button { min-height: 30px; font-size: 13px; }
.week button:not(:hover) { background: var(--soft); }
.week button[aria-pressed="true"] {
  color: var(--brand-ink); background: var(--brand-soft); font-weight: 650;
  box-shadow: inset 0 0 0 1px var(--selection-border);
}
.week button[aria-disabled="true"] { cursor: default; }
.repeat-end { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.repeat-end button { padding: 3px 7px; color: var(--danger); font-size: 12px; }
</style>
