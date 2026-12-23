<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { Priority, Task } from "./tasks";
import { isCompositionKey, priorityLabels } from "./tasks";
import DateControl from "./DateControl.vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import UiIcon from "./UiIcon.vue";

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
const deleting = ref(false);
const menuTrigger = ref<HTMLButtonElement>();
function closeMenu(focus = false) {
  menu.value = false;
  deleting.value = false;
  if (focus) menuTrigger.value?.focus();
}
function changePriority(priority: Priority) {
  closeMenu(true);
  if (!props.locked && priority !== props.task.priority) emit("priority", priority);
}
function confirmDelete() {
  closeMenu(true);
  if (!props.locked) emit("remove");
}
watch(() => props.locked, locked => { if (locked) closeMenu(); });

async function startEditing() {
  draft.value = props.task.title;
  editing.value = true;
  emit("editing", true);
  closeMenu();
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
      <button ref="menuTrigger" class="more-row" type="button" :aria-label="'任务操作：' + task.title" aria-haspopup="dialog" :aria-expanded="menu"
        :disabled="locked" @click="menu ? closeMenu() : menu = true"><UiIcon name="ellipsis" :size="17" /></button>
    </div>
    <AnchoredPopover v-if="menu && menuTrigger" :anchor="menuTrigger" label="任务选项" :width="220" @dismiss="closeMenu">
      <template v-if="!deleting">
        <p class="menu-label">优先级</p>
        <div class="priority-options" role="group" aria-label="优先级">
          <button v-for="priority in (['high','normal','low'] as const)" :key="priority" type="button"
            :aria-label="'优先级：' + priorityLabels[priority]" :aria-pressed="task.priority === priority" @click="changePriority(priority)">{{ priorityLabels[priority] }}</button>
        </div>
        <button class="delete-option" type="button" @click="deleting = true">删除任务…</button>
      </template>
      <template v-else>
        <strong class="delete-question">删除这条待办？</strong>
        <p class="delete-copy">删除后仍可立即撤销。</p>
        <div class="delete-actions"><button type="button" @click="closeMenu(true)">取消</button><button type="button" class="danger-button" @click="confirmDelete">确认删除</button></div>
      </template>
    </AnchoredPopover>
  </li>
</template>

<style scoped>
.task-row { border-bottom:1px solid var(--line); padding:10px 1px; }
.task-main { display: grid; grid-template-columns:21px minmax(0, 1fr) auto 23px; align-items:start; gap:6px; }
.task-check {
  appearance: none; display: grid; place-content: center; margin: 3px 0 0;
  width:19px; height:19px; border:1.5px solid var(--control-border);
  border-radius: 50%; background: transparent; cursor: pointer;
  accent-color: var(--accent-fill); flex-shrink: 0;
}
.task-check:checked { border-color: var(--accent-fill); background: var(--accent-fill); }
.task-check:checked::after {
  content: ""; width: 8px; height: 4px; transform: translateY(-1px) rotate(-45deg);
  border-left: 2px solid var(--accent-text); border-bottom: 2px solid var(--accent-text);
}
.title-cell { min-width: 0; }
.task-title { width: 100%; padding: 3px 1px; text-align: left; border-radius: 5px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.45; font-weight: 530; }
.task-title:hover:not(:disabled) { color: var(--accent); background: var(--hover); }
.completed .task-title { color: var(--muted); text-decoration: line-through; }
textarea { resize: vertical; min-height: 42px; width: 100%; padding: 3px; font-size: 14px; line-height: 1.45; background: var(--field); }
.more-row { display:grid; place-items:center; width:23px; height:28px; padding:0; color:var(--muted); border-radius:9px; opacity:.86; }
.task-row:hover .more-row,.more-row:focus-visible,.more-row[aria-expanded="true"] { opacity:1; }
.menu-label,.delete-copy {color:var(--muted);font-size:12px;margin:1px 0 6px;}
.priority-options {display:flex;gap:3px;}
.priority-options button {flex:1;padding:7px 3px;background:var(--soft);font-size:12px;}
.priority-options button[aria-pressed="true"] {background:var(--accent-fill);color:var(--accent-text);}
.delete-option {display:block;width:100%;text-align:left;margin-top:7px;padding:8px;color:var(--danger);border-top:1px solid var(--line);border-radius:5px;font-size:13px;}
.delete-question {display:block;font-size:14px;margin-bottom:5px;}
.delete-actions {display:flex;justify-content:flex-end;gap:6px;}
.delete-actions button {padding:7px 9px;background:var(--soft);font-size:12px;}
.delete-actions .danger-button {color:var(--danger);font-weight:650;}
.priority-tag { font-size:11px; color:var(--muted); white-space:nowrap; }
.priority-tag.high { color: var(--accent); font-weight: 700; }
@media (forced-colors: active) {
  .task-check { appearance: auto; display: inline-block; }
  .task-check:checked::after { content: none; }
}
</style>
