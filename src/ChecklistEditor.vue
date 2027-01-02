<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import UiIcon from "./UiIcon.vue";
import { isCompositionKey, type ChecklistItem } from "./tasks";

const rows = defineModel<ChecklistItem[]>({required:true});
const completed = computed(() => rows.value.filter(item=>item.done).length);
const list = ref<HTMLElement>();
const composing = ref(false);
function add() {
  if (rows.value.length >= 20) return;
  rows.value.push({text:"",done:false});
  void nextTick(() => list.value?.querySelector<HTMLInputElement>("li:last-child input[type=text]")?.focus());
}
function enter(event: KeyboardEvent, text: string) {
  // Let the IME commit its candidate before treating Enter as a checklist action.
  if (isCompositionKey(event, composing.value)) return;
  event.preventDefault(); // Keep the parent form from submitting, even when no row can be added.
  if (!event.repeat && text.trim()) add();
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
          :aria-label="'准备事项 '+(i+1)" placeholder="填写准备事项" @keydown.enter="enter($event, row.text)"
          @compositionstart="composing = true" @compositionend="composing = false" @blur="composing = false">
        <button type="button" :aria-label="'移除步骤 '+(i+1)" @click="rows.splice(i,1)"><UiIcon name="x" :size="14" /></button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.checklist-editor { display:grid; gap:4px; padding-block:6px; }
.bar,li,button { display:flex;align-items:center;gap:6px;min-width:0; }
.bar { font-weight: 600; font-size: 13px; }
.bar > svg, li button { color: var(--muted); }
.bar button { margin-left: auto; color: var(--brand-ink); font-size: 13px; font-weight: 500; }
button { padding:5px 7px;min-height:28px; }
ul { list-style:none; padding:0; margin:0; }
li { padding:3px 0; }
input[type=text] { flex: 1; font-size: 13px; padding: 6px 7px; border: 1px solid var(--outline); background: var(--field); }
small { font-size: 12px; font-variant-numeric: tabular-nums; }
.done, small { color:var(--muted); }
.done { text-decoration:line-through; }
</style>
