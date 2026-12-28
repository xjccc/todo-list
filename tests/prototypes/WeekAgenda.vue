<script setup lang="ts">
import { ref } from "vue";
import UiIcon from "../../src/UiIcon.vue";
import { today, now, tasks } from "./week-agenda-fixture.ts";
import { weekAgenda } from "./week-agenda.ts";

const days = weekAgenda(tasks, today, now);
const opened = ref<string | null>(null);

function toggle(date: string) {
  opened.value = opened.value === date ? null : date;
}

function weekday(date: string): string {
  // Interpret the date label on a calendar axis, not as a zoned instant.
  const [year, month, day] = date.split("-").map(Number);
  const point = new Date(0);
  point.setUTCFullYear(year, month - 1, day);
  return "周" + "日一二三四五六"[point.getUTCDay()];
}
</script>

<template>
  <main class="todo week-prototype" data-theme="system">
    <header>
      <div class="eyebrow"><UiIcon name="calendar" :size="16"/> 待办清单 · 隔离原型</div>
      <h1>未来 7 天安排</h1>
      <p class="range">明天起 · <time :datetime="days[0].date">{{ days[0].date }}</time> 至 <time :datetime="days[6].date">{{ days[6].date }}</time></p>
      <p class="muted">按已有任务的计划执行日、截止日查看每天事项，不改动清单。</p>
    </header>
    <div class="legend">
      <span class="chip plan"><UiIcon name="calendar-check" :size="14"/>计划：打算执行</span>
      <span class="chip due"><UiIcon name="flag" :size="14"/>截止：最晚完成</span>
    </div>
    <section class="days" aria-label="未来七天">
      <article v-for="day in days" :key="day.date" class="day" :class="{open: opened === day.date}">
        <button type="button" class="day-toggle" :aria-expanded="opened === day.date"
          :aria-controls="'day-' + day.date" @click="toggle(day.date)">
          <span class="day-heading">
            <span class="date"><time :datetime="day.date">{{ day.date }}</time> <small>{{weekday(day.date)}}</small></span>
            <strong class="count">{{ day.entries.length }} 项</strong>
          </span>
          <span class="day-meta">
            <span>计划 {{ day.plannedCount }} · 截止 {{ day.dueCount }}</span>
            <UiIcon :name="opened === day.date ? 'chevron-down' : 'chevron-right'" :size="16"/>
          </span>
        </button>
        <div :id="'day-' + day.date" v-show="opened === day.date" class="day-details">
          <p v-if="!day.entries.length" class="empty muted">这一天暂无已有计划或截止事项。</p>
          <ul v-else class="task-list" :aria-label="day.date + ' 的事项'">
            <li v-for="entry in day.entries" :key="entry.task.id">
              <strong class="task-title">{{ entry.task.title }}</strong>
              <div class="task-meta">
                <span v-if="entry.planned" class="chip plan">计划</span>
                <span v-if="entry.due" class="chip due">截止<span v-if="entry.task.dueTime"> {{ entry.task.dueTime }}</span></span>
                <span v-if="entry.waiting" class="chip follow"><UiIcon name="follow" :size="13"/>跟进中 · {{ entry.task.schedule?.waitingUntil }}</span>
              </div>
            </li>
          </ul>
        </div>
      </article>
    </section>
    <footer class="muted">
      同日双标签只计 1 项，跨日分别计入。已完成、无日期、仅逾期等非窗口事项不纳入这里；不推算重复事项的未来实例。
      <p>只读合成数据 · 试用基准 {{ today }} · 不保存</p>
    </footer>
  </main>
</template>

<style scoped>
.week-prototype { min-height: 100%; max-width: 660px; margin: 0 auto; padding: 18px 14px 24px; color: var(--text); background: var(--base); display: flex; flex-direction: column; gap: 12px; }
header { padding: 2px 2px 0; }
.eyebrow { display: flex; align-items: center; gap: 5px; color: var(--muted); font-size: 12px; }
h1 { font-size: 24px; line-height: 1.2; margin: 8px 0; }
.range { font-variant-numeric: tabular-nums; font-weight: 600; margin: 0 0 6px; overflow-wrap: anywhere; }
header p, footer p { margin: 4px 0 0; }
.legend, .task-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border-radius: 7px; border: 1px solid var(--outline); font-size: 12px; line-height: 1.4; max-width: 100%; overflow-wrap: anywhere; }
.plan { background: var(--brand-soft); color: var(--brand-ink); }
.due { background: var(--warning-surface); color: var(--warning); }
.follow { background: var(--subtle); color: var(--muted); }
.days { display: grid; gap: 6px; }
.day { border-radius: 13px; border: 1px solid var(--outline); background: var(--surface); min-width: 0; }
.day.open { border-color: var(--selection-border); }
.day-toggle { display: grid; gap: 5px; text-align: left; width: 100%; padding: 9px 12px; min-height: 52px; border-radius: 12px; }
.day-heading, .day-meta { display: flex; align-items: center; justify-content: space-between; gap: 5px; min-width: 0; }
.date { font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.date small { color: var(--muted); font-size: 12px; font-weight: 400; }
.count { font-variant-numeric: tabular-nums; color: var(--brand-ink); flex: none; }
.day-meta { color: var(--muted); font-size: 12px; }
.day-details { padding: 0 12px 8px; }
.task-list { list-style: none; padding: 0; margin: 0; }
.task-list li { border-top: 1px solid var(--line); padding: 9px 0; min-width: 0; }
.task-title { display: block; font-weight: 500; margin-bottom: 5px; overflow-wrap: anywhere; }
.empty { border-top: 1px solid var(--line); margin: 0; padding: 9px 0 3px; }
footer { padding: 1px 2px; overflow-wrap: anywhere; }
</style>
