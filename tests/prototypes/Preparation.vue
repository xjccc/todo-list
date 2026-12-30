<script setup lang="ts">
import { today, now, preparationFixture } from "./preparation-fixture.ts";
import { todayPreparation, remainingPreparation } from "./preparation.ts";
import type { PreparationRow } from "./preparation.ts";

const query = new URLSearchParams(location.search);
const baseline = query.get("view") === "rows";
const rows = todayPreparation(preparationFixture(query.get("case") === "alternate"), today, now);
const remaining = remainingPreparation(rows);
const total = remaining.reduce((sum,row) => sum + row.items.length,0);
function meta(row: PreparationRow): string[] {
  return [row.planDate && `计划 ${row.planDate}`, row.dueDate && `截止 ${row.dueDate}${row.dueTime ? ' ' + row.dueTime : ''}`,
    row.focusDate === today && "今日重点", row.waitingUntil && `跟进 ${row.waitingUntil}`].filter((value): value is string => !!value);
}
</script>

<template>
  <main class="todo preparation" data-theme="system">
    <header>
      <p class="eyebrow">待办清单 · 隔离试用</p>
      <h1>{{ baseline ? '今日任务（合成对照）' : '今天还要准备什么？' }}</h1>
      <p class="stamp"><time :datetime="today">{{ today }}</time> · {{ now }}</p>
      <p class="muted">{{ baseline ? '逐项打开任务，查看其准备清单。' : '把今日未完成任务的待准备事项集中查看，原清单保持不变。' }}</p>
    </header>
    <template v-if="!baseline">
      <p class="summary"><strong>{{ total }}</strong> 项待准备 <span>· {{ remaining.length }} 项任务</span></p>
      <section aria-label="待准备事项" class="groups">
        <p v-if="!remaining.length" class="empty">今日没有待准备事项。</p>
        <article v-for="row in remaining" :key="row.id" class="card" :aria-label="row.title">
          <h2>{{ row.title }}<small>{{ row.items.length }} 项</small></h2>
          <p class="tags"><span v-for="label in meta(row)" :key="label">{{ label }}</span></p>
          <ul :aria-label="row.title + ' 的待准备事项'">
            <li v-for="(item, index) in row.items" :key="index"><span class="dot" aria-hidden="true"></span>{{ item.text }}</li>
          </ul>
        </article>
      </section>
    </template>
    <section v-else aria-label="今日任务逐项查看" class="groups">
      <details v-for="row in rows" :key="row.id" class="card row">
        <summary><strong>{{ row.title }}</strong><small v-if="row.items.length">准备 {{ row.items.filter(item => item.done).length }}/{{ row.items.length }}</small></summary>
        <p class="tags"><span v-for="label in meta(row)" :key="label">{{ label }}</span></p>
        <ul v-if="row.items.length" :aria-label="row.title + ' 的准备清单'">
          <li v-for="(item, index) in row.items" :key="index"><span class="state">{{ item.done ? '已准备' : '待准备' }}</span>{{ item.text }}</li>
        </ul>
        <p v-else class="empty">未设置准备清单。</p>
      </details>
    </section>
    <details class="scope">
      <summary>查看范围与说明</summary>
      <p>今日范围沿用已有计划、截止、今日重点、到点跟进规则。已完成任务及未来等待不纳入；未生成的重复事项不推算。准备项只读，不是新任务，也不会自动勾选或提醒。</p>
    </details>
    <footer class="muted">合成数据 · 只读 · 无保存或网络服务</footer>
  </main>
</template>

<style scoped>
.preparation {max-width:660px;min-height:100%;margin:auto;padding:16px 14px 24px;display:flex;flex-direction:column;gap:10px;background:var(--base);color:var(--text);overflow-wrap:anywhere;}
header {padding:0 2px;} header p {margin:5px 0 0;} .eyebrow {color:var(--muted);font-size:12px;} h1 {margin:6px 0;font-size:23px;line-height:1.25;} .stamp {font-variant-numeric:tabular-nums;font-weight:600;}
.summary {margin:0;padding:10px 12px;border:1px solid var(--selection-border);background:var(--brand-soft);border-radius:12px;color:var(--brand-ink);font-weight:600;} .summary strong {font-size:22px;} .summary span {font-size:13px;}
.groups {display:grid;gap:8px;min-width:0;} .card {padding:10px 12px;background:var(--surface);border:1px solid var(--outline);border-radius:12px;min-width:0;}
h2 {font-size:15px;display:flex;align-items:baseline;justify-content:space-between;gap:5px;margin:0;} small {color:var(--muted);font-weight:500;flex:none;font-size:12px;}
.tags {display:flex;flex-wrap:wrap;gap:4px;margin:6px 0;min-width:0;} .tags span {padding:2px 6px;border-radius:6px;background:var(--subtle);color:var(--muted);font-size:12px;line-height:1.4;max-width:100%;}
ul {list-style:none;padding:0;margin:0;} li {display:flex;gap:8px;align-items:baseline;border-top:1px solid var(--line);padding:6px 0;} li:last-child {padding-bottom:1px;}
.dot {width:7px;height:7px;border-radius:50%;background:var(--accent-fill);flex:none;align-self:center;} .state {font-size:12px;color:var(--muted);flex:none;}
summary {cursor:pointer;border-radius:5px;line-height:1.75;} .row summary small {margin-left:7px;} .row:not([open]) .tags {display:none;} .scope {padding:0 2px;color:var(--muted);font-size:13px;} .scope p {margin:4px 0;line-height:1.5;} .empty {color:var(--muted);margin:6px 0;}
footer {padding:0 2px;}
</style>
