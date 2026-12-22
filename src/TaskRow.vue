<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
import type { Priority, Task } from "./tasks";
import { isCompositionKey, priorityLabels } from "./tasks";
import DateControl from "./DateControl.vue";

const props = defineProps<{ task: Task; today: string; locked: boolean }>();
const emit = defineEmits<{
  editing: [active: boolean];
  rename: [title: string, done: () => void];
  reschedule: [date: string | null];
  complete: [completed: boolean];
  remove: [];
  priority: [priority: Priority];
}>();

const editing = ref(false);
const saving = ref(false);
const draft = ref("");
const editor = ref<HTMLTextAreaElement>();
const titleButton = ref<HTMLButtonElement>();
const composing = ref(false);
const menu = ref(false);

async function startEditing() {
  draft.value = props.task.title;
  editing.value = true;
  emit("editing", true);
  menu.value = false;
  await nextTick();
  editor.value?.focus();
  editor.value?.select();
}

function finishEditing(focusTitle = false) {
  editing.value = false;
  emit("editing", false);
  saving.value = false;
  if (focusTitle) nextTick(() => titleButton.value?.focus());
}

onBeforeUnmount(() => { if (editing.value) emit("editing", false); });

function save(focusTitle = false) {
  if (!editing.value || saving.value || composing.value || props.locked) return;
  const title = draft.value.trim();
  if (!title || title === props.task.title) {
    finishEditing(focusTitle);
    return;
  }
  saving.value = true;
  emit("rename", title, () => finishEditing(focusTitle));
}

function complete(event: Event) {
  const target = event.target as HTMLInputElement;
  // Keep the native checkbox in its last committed state until SQLite confirms.
  target.checked = props.task.completed;
  emit("complete", !props.task.completed);
}

function keydown(event: KeyboardEvent) {
  if (isCompositionKey(event, composing.value)) return;
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    save(true);
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (!saving.value) finishEditing(true);
  }
}
</script>

<template>
  <li class="task-row" :class="{ completed: task.completed }" :data-task-id="task.id">
    <div class="task-main">
      <input type="checkbox" class="task-check" :checked="task.completed" :disabled="locked"
        :aria-label="(task.completed ? '恢复：' : '完成：') + task.title"
        @change="complete" />
      <div class="title-cell">
        <textarea v-if="editing" ref="editor" v-model="draft" rows="2" maxlength="2000" aria-label="修改任务标题"
          :disabled="saving || locked" @keydown="keydown" @compositionstart="composing = true"
          @compositionend="composing = false" @blur="save()" />
        <button v-else ref="titleButton" type="button" class="task-title" :disabled="locked"
          :aria-label="'修改：' + task.title" @click="startEditing">{{ task.title }}<span v-if="task.priority === 'high' || task.priority === 'low'" class="priority-tag" :class="task.priority"> · {{ priorityLabels[task.priority] }}</span></button>
      </div>
      <DateControl :value="task.dueDate" :today="today" :completed="task.completed" :disabled="locked"
        :label="'调整日期 ' + task.title" @change="emit('reschedule', $event)" />
      <button class="more-row" type="button" :aria-label="'任务操作：' + task.title" :aria-expanded="menu"
        :disabled="locked" @click="menu = !menu">···</button>
    </div>
    <div v-if="menu" class="row-actions">
      <label>优先级 <select :aria-label="'优先级：' + task.title" :value="task.priority ?? 'normal'" :disabled="locked" @change="emit('priority', ($event.target as HTMLSelectElement).value as Priority)"><option value="high">高</option><option value="normal">普通</option><option value="low">低</option></select></label>
      <button type="button" :disabled="locked" @click="menu = false; emit('remove')">删除任务</button>
      <button type="button" @click="menu = false">取消</button>
    </div>
  </li>
</template>

<style scoped>
.task-row { border-bottom: 1px solid var(--line); padding: 9px 1px; }
.task-main { display: grid; grid-template-columns: 21px minmax(0, 1fr) auto 22px; align-items: start; gap: 8px; }
.task-check {
  appearance: none; display: grid; place-content: center; margin: 3px 0 0;
  width: 19px; height: 19px; border: 1.6px solid var(--control-border);
  border-radius: 50%; background: transparent; cursor: pointer;
  accent-color: var(--accent-fill); flex-shrink: 0;
}
.task-check:checked { border-color: var(--accent-fill); background: var(--accent-fill); }
.task-check:checked::after {
  content: ""; width: 8px; height: 4px; transform: translateY(-1px) rotate(-45deg);
  border-left: 2px solid var(--accent-text); border-bottom: 2px solid var(--accent-text);
}
.title-cell { min-width: 0; }
.task-title { width: 100%; padding: 3px 1px; text-align: left; border-radius: 5px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.45; font-weight: 520; }
.task-title:hover:not(:disabled) { color: var(--accent); background: var(--hover); }
.completed .task-title { color: var(--muted); text-decoration: line-through; }
textarea { resize: vertical; min-height: 42px; width: 100%; padding: 3px; font-size: 14px; line-height: 1.45; background: var(--field); }
.more-row { font-weight: 700; padding: 3px 0; color: var(--muted); }
.row-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; margin-top: 6px; }
.row-actions button { background: var(--soft); border: 1px solid var(--line); padding: 5px 9px; font-size: 12px; }
.row-actions button:nth-child(2) { color: var(--danger); }
.priority-tag { font-size: 11px; color: var(--muted); white-space: nowrap; }
.priority-tag.high { color: var(--accent); font-weight: 700; }
.row-actions label { display: flex; align-items: center; gap: 4px; font-size: 12px; }
@media (forced-colors: active) {
  .task-check { appearance: auto; display: inline-block; }
  .task-check:checked::after { content: none; }
}
</style>
