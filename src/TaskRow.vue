<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { Deadline, Priority, Task } from "./tasks";
import { advanceTime, countdown, isCompositionKey, priorityLabels, repeatLabel, shortDateLabel, waiting } from "./tasks";
import DateControl from "./DateControl.vue";
import FocusTitle from "./FocusTitle.vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  task: Task;
  today: string;
  now: string;
  locked: boolean;
  compact?: boolean;
  marqueeTitles?: boolean;
  previewOpen?: boolean;
  upcoming?: boolean;
  snooze?: string;
  remindersOn?: boolean | null;
}>();
const emit = defineEmits<{
  editing: [active: boolean];
  rename: [title: string, done: () => void];
  reschedule: [deadline: Deadline];
  complete: [completed: boolean];
  remove: [expected: Task];
  priority: [priority: Priority];
  highlight: [];
  schedule: [];
  skip: [];
  preview: [trigger: HTMLElement];
}>();

const editing = ref(false);
const saving = ref(false);
const draft = ref("");
const editor = ref<HTMLTextAreaElement>();
const titleButton = ref<HTMLButtonElement>();
const composing = ref(false);
const menu = ref(false);
const deleting = shallowRef<Task | null>(null);
const menuTrigger = ref<HTMLButtonElement>();
const cancelDelete = ref<HTMLButtonElement>();
const priorities: Priority[] = ["high", "normal", "low"];
const highlighted = computed(() => props.task.schedule?.focusDate === props.today);
const summary = computed(() => {
  const { task, today, now, snooze, compact } = props;
  if (task.completed) return "";
  const { waitingUntil, planDate, remindBefore, repeat } = task.schedule ?? {};
  const details: string[] = [];
  if (highlighted.value) details.push("今日重点");
  if (!compact && planDate) details.push("计划 " + shortDateLabel(planDate, today, true));
  if (waitingUntil) {
    const [date, time] = waitingUntil.split(" ");
    details.push(waiting(task, today, now) ? shortDateLabel(date, today, true, time) + " 跟进" : "待跟进");
  }
  if (props.upcoming) {
    const remaining = countdown(task, today, now);
    if (remaining) details.push(remaining);
  }
  if (snooze && snooze >= today + " " + now) details.push(snooze.replace(today + " ", "") + " 再提醒");
  else if (remindBefore && task.dueTime && task.dueDate) {
    const at = advanceTime(task.dueDate, task.dueTime, remindBefore);
    if (at && (!waitingUntil || waitingUntil < at)) details.push(at.replace(today + " ", "") + " 提醒");
  }
  if (repeat && !compact) details.push(repeatLabel(repeat));
  if (props.remindersOn === false && (waitingUntil || remindBefore || snooze)) details.push("提醒已关闭");
  return details.join(" · ");
});

// Reordering the list after a save can detach the focused button briefly.
// Restore it only if the write succeeded and focus has not moved elsewhere.
let pendingFocus: { trigger: HTMLButtonElement; saved: () => boolean } | undefined;
function clearPendingFocus() {
  pendingFocus = undefined;
  document.removeEventListener("focusin", clearPendingFocus);
}
function rememberTrigger(saved: () => boolean) {
  if (!(document.activeElement instanceof HTMLButtonElement)) return;
  pendingFocus = { trigger: document.activeElement, saved };
  document.addEventListener("focusin", clearPendingFocus, { once: true });
}
function reschedule(deadline: Deadline) {
  rememberTrigger(() => props.task.dueDate === deadline.dueDate && (props.task.dueTime ?? null) === deadline.dueTime);
  emit("reschedule", deadline);
}
function navigateMenu(event: KeyboardEvent) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const buttons = Array.from((event.currentTarget as HTMLElement).querySelectorAll("button"));
  const current = buttons.findIndex(button => button === document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  buttons[(current + step + buttons.length) % buttons.length].focus();
}
async function askDelete() {
  deleting.value = { ...props.task };
  await nextTick();
  cancelDelete.value?.focus({ preventScroll: true });
}
function closeMenu(focus = false) {
  menu.value = false;
  deleting.value = null;
  if (focus) menuTrigger.value?.focus();
}
function changePriority(priority: Priority) {
  closeMenu(true);
  if (props.locked || priority === props.task.priority) return;
  rememberTrigger(() => props.task.priority === priority);
  emit("priority", priority);
}
function confirmDelete() {
  const expected = deleting.value;
  closeMenu(true);
  if (!props.locked && expected) emit("remove", expected);
}
watch(() => props.locked, locked => {
  if (locked) closeMenu();
  else if (pendingFocus) {
    const { trigger, saved } = pendingFocus;
    clearPendingFocus();
    if (saved() && trigger.isConnected && document.activeElement === document.body) trigger.focus();
  }
}, { flush: "post" });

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

onBeforeUnmount(() => {
  if (pendingFocus) clearPendingFocus();
  if (editing.value) emit("editing", false);
});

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
  <li class="task-row" :class="{ completed: task.completed, 'focus-row': compact }" :data-task-id="task.id">
    <div class="task-main">
      <input type="checkbox" class="task-check" :checked="task.completed" :disabled="locked"
        :aria-label="(task.completed ? '恢复：' : '完成：') + task.title"
        @change="complete" />
      <div class="title-cell" :class="{ 'compact-title': compact }">
        <FocusTitle v-if="compact" :title="task.title" :enabled="!!marqueeTitles" :locked="locked"
          :preview-open="!!previewOpen" @preview="emit('preview', $event)" />
        <textarea v-else-if="editing" ref="editor" v-model="draft" rows="2" maxlength="2000" aria-label="修改任务标题"
          :disabled="saving || locked" @keydown="keydown" @compositionstart="composing = true"
          @compositionend="composing = false" @blur="save()" />
        <button v-else ref="titleButton" type="button" class="task-title" :disabled="locked"
          :aria-label="'修改：' + task.title" @click="startEditing">{{ task.title }}<UiIcon
            v-if="task.priority === 'high' || task.priority === 'low'" class="priority-flag"
            :class="task.priority" name="flag" :size="14" /></button>
      </div>
      <DateControl :value="task.dueDate" :time="task.dueTime" :today="today" :now="now" :completed="task.completed" :disabled="locked"
        :label="'调整日期 ' + task.title" @change="reschedule" />
      <button ref="menuTrigger" class="more-row" type="button" :aria-label="'任务操作：' + task.title" aria-haspopup="dialog" :aria-expanded="menu"
        :title="(priorityLabels[task.priority] ?? priorityLabels.normal) + '优先级 · 任务操作'"
        :disabled="locked" @click="menu ? closeMenu() : menu = true"><UiIcon name="ellipsis" :size="20" /></button>
    </div>
    <button v-if="summary" class="schedule-summary" :title="summary" :disabled="locked" :aria-label="'查看安排：'+task.title"
      @click="emit('schedule')">{{ summary }}</button>
    <AnchoredPopover v-if="menu && menuTrigger" :anchor="menuTrigger" label="任务选项" :width="deleting ? 246 : 174" @dismiss="closeMenu">
      <div v-if="!deleting" class="task-menu" @keydown="navigateMenu">
        <div class="priority-options" role="group" aria-label="优先级">
          <button v-for="priority in priorities" :key="priority" type="button"
            :data-initial-focus="task.priority === priority ? '' : undefined"
            :aria-label="'优先级：' + priorityLabels[priority]" :aria-pressed="task.priority === priority" @click="changePriority(priority)">
            <UiIcon name="flag" class="priority-flag" :class="priority" />
            {{ priority === 'normal' ? '普通' : priorityLabels[priority] + '优先级' }}
            <UiIcon v-if="task.priority === priority" class="selected-mark" name="check" />
          </button>
        </div>
        <template v-if="!task.completed">
          <button v-if="!task.schedule?.waitingUntil" type="button" @click="closeMenu(true); emit('highlight')">
            <UiIcon name="pin" />{{ highlighted ? '取消今日重点' : '设为今日重点' }}
          </button>
          <button type="button" @click="closeMenu(true); emit('schedule')"><UiIcon name="clock" />计划与提醒…</button>
          <button v-if="task.schedule?.repeat" type="button" @click="closeMenu(true); emit('skip')"><UiIcon name="chevron-right" />跳过本次</button>
        </template>
        <button class="delete-option" type="button" @click="askDelete"><UiIcon name="trash" />删除任务…</button>
      </div>
      <div v-else class="delete-confirm">
        <strong class="delete-question">删除这条待办？</strong>
        <div class="delete-actions">
          <button ref="cancelDelete" type="button" @click="closeMenu(true)">取消</button>
          <button type="button" class="danger-button" @click="confirmDelete">确认删除</button>
        </div>
      </div>
    </AnchoredPopover>
  </li>
</template>

<style scoped>
.task-row { position: relative; padding: 8px 0; }
.task-row::after {
  content: ""; position: absolute; inset: auto 0 0 37px; height: 1px; background: var(--line);
}
.task-row:last-child::after { left: 0; }
.task-main {
  display: grid; grid-template-columns: 27px minmax(0, 1fr) auto 26px;
  gap: 7px; align-items: start;
}
.task-main .task-check { justify-self: center; margin: 5px 0 0; }
.title-cell { min-width: 0; font-size: 15px; font-weight: 450; line-height: 1.45; }
.task-title {
  width: 100%; min-height: 30px; padding: 4px 2px; text-align: left;
  border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere;
}
.task-title:hover:not(:disabled) { color: var(--accent); }
.completed .task-title { color: var(--muted); text-decoration: line-through; }
textarea { resize: vertical; min-height: 42px; width: 100%; padding: 4px; background: var(--field); }
.more-row {
  display: grid; place-items: center; height: 30px; padding: 0; color: var(--muted);
  border-radius: 10px;
}
.more-row[aria-expanded="true"] { background: var(--soft); color: var(--text); }
.focus-row { padding-block: 6px; }
.schedule-summary {
  margin-left: 33px; max-width: calc(100% - 33px); padding: 2px 3px 3px; text-align: left;
  font-size: 12px; line-height: 1.35; font-variant-numeric: tabular-nums; color: var(--focus);
  overflow-wrap: anywhere;
}
.focus-row:has(.schedule-summary) { padding-block: 0; }
.focus-row .schedule-summary {
  display: block; padding-block: 0 2px; line-height: 15px; margin-top: -2px;
  white-space: nowrap; text-overflow: ellipsis; overflow: hidden;
}
.focus-row .title-cell { align-self: center; font-size: 14px; padding-inline: 2px; }
.priority-flag.high { color: light-dark(#c83c24, #ff9a8b); }
.priority-flag.normal { color: light-dark(#2458bd, #83b4ff); }
.priority-flag.low { color: var(--muted); }
.task-title .priority-flag { margin-left: 4px; vertical-align: -2px; }
.task-menu button {
  display: flex; align-items: center; gap: 11px; width: 100%; min-height: 33px;
  padding: 6px 9px; font-size: 14px; text-align: left; border-radius: 9px;
}
.priority-options { padding-bottom: 5px; margin-bottom: 5px; border-bottom: 1px solid var(--line); }
.priority-options button[aria-pressed="true"] { background: var(--tint); font-weight: 550; }
.selected-mark { margin-left: auto; color: var(--accent); }
.delete-option { color: var(--danger); }
.delete-confirm { padding: 9px 5px 5px; }
.delete-question { display: block; font-size: 16px; text-align: center; margin-bottom: 16px; }
.delete-actions { display: flex; gap: 9px; }
.delete-actions button {
  flex: 1; padding: 8px; border-radius: 10px; background: var(--soft);
  border: 1px solid var(--line); font-weight: 540;
}
.delete-actions .danger-button {
  color: var(--danger); background: var(--error-surface);
  border-color: color-mix(in srgb, var(--danger) 16%, transparent);
}
.delete-actions button:not(:disabled):hover { border-color: currentColor; }
@media (max-width: 339px) {
  .task-main { gap: 5px; grid-template-columns: 24px minmax(0, 1fr) auto 24px; }
  .task-row:not(:last-child)::after { left: 31px; }
}
</style>
