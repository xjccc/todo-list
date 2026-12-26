<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import UiIcon from "./UiIcon.vue";
import type { ChecklistItem } from "./tasks";

const rows = defineModel<ChecklistItem[]>({required:true});
const completed = computed(() => rows.value.filter(item=>item.done).length);
const list = ref<HTMLElement>();
function add() {
  if (rows.value.length >= 20) return;
  rows.value.push({text:"",done:false});
  void nextTick(() => list.value?.querySelector<HTMLInputElement>("li:last-child input[type=text]")?.focus());
}
</script>

<template>
  <div class="checklist-editor">
    <div class="bar">
      <UiIcon name="check-square" :size="16" />准备清单
      <small v-if="rows.length">{{ completed }}/{{ rows.length }}</small>
      <button type="button" :disabled="rows.length>=20" @click="add"><UiIcon name="plus" :size="14"/>添加步骤</button>
    </div>
    <ul ref="list">
      <li v-for="(row,i) in rows" :key="i">
        <input type="checkbox" class="task-check" v-model="row.done" :aria-label="'勾选步骤 '+(i+1)">
        <input type="text" maxlength="160" v-model="row.text" :class="{ done:row.done }"
          :aria-label="'准备事项 '+(i+1)" placeholder="填写准备事项" @keydown.enter.prevent="!$event.isComposing && row.text.trim() && add()">
        <button type="button" :aria-label="'移除步骤 '+(i+1)" @click="rows.splice(i,1)"><UiIcon name="x" :size="14" /></button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.checklist-editor { display:grid; gap:4px; padding-block:6px; }
.bar,li,button { display:flex;align-items:center;gap:6px;min-width:0; }
.bar { font-weight:550; font-size:14px; }
.bar button { margin-left:auto; color:var(--brand-ink); background:var(--brand-soft); font-size:12px; }
button { padding:5px 7px;min-height:28px; }
ul { list-style:none; padding:0; margin:0; }
li { padding:3px 0; }
input[type=text] { flex:1; min-width:0; font-size:13px; padding:6px 7px; border:1px solid var(--line); border-radius:8px; background:var(--field); }
.done, small { color:var(--muted); }
.done { text-decoration:line-through; }
</style>
