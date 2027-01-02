<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { Deadline, Priority, Task } from "./tasks";
import type { EditCheckboxActivation, PrepareTitleEdit, TitleEdit } from "./taskTitleEdit";
import { advanceTime, countdown, isCompositionKey, priorityLabels, repeatLabel, shortDateLabel, waiting } from "./tasks";
import { openLink, taskLink } from "./taskLink";
import { taskIcon } from "./intent";
import { hasReminderTime, hasTimedDeadline } from "./reminderStatus";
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
  editing: [prepare: PrepareTitleEdit | null];
  rename: [expected: Task, title: string, finish: () => void];
  reschedule: [deadline: Deadline];
  complete: [completed: boolean, activation?: EditCheckboxActivation];
  remove: [expected: Task];
  priority: [priority: Priority];
  highlight: [];
  schedule: [];
  automation: [];
  skip: [];
  preview: [trigger: HTMLElement];
}>();

// An in-flight click must not finish the replacement task after a refresh.
// Key only the checkbox so an open title editor keeps its draft.
const checkKey = computed(() => JSON.stringify(props.task));
const editing = shallowRef<Task | null>(null);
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
const canHighlight = computed(() => !props.task.completed && !props.task.schedule?.waitingUntil);
const link = computed(() => taskLink(props.task.title));
const linkError = ref("");
const scene = computed(() => link.value ? "link" : taskIcon(props.task));
async function visitLink() {
  const target = link.value;
  if (props.locked || !target) return;
  try {
    await openLink(target.url);
    closeMenu(true);
  } catch (cause) {
    if (menu.value && link.value === target) linkError.value = String(cause);
  }
}
const summaryIcon = computed(() => {
  const { waitingUntil, remindBefore, repeat } = props.task.schedule ?? {};
  if (waitingUntil) return "follow";
  if (props.upcoming && countdown(props.task, props.today, props.now)) return "timer";
  if (props.snooze || remindBefore || (props.remindersOn === false && hasTimedDeadline(props.task))) return "bell";
  if (repeat) return "repeat";
  return "calendar-check";
});
const summary = computed(() => {
  const { task, today, now, snooze, compact } = props;
  if (task.completed) return "";
  const { waitingUntil, planDate, remindBefore, repeat } = task.schedule ?? {};
  const details: string[] = [];
  const steps = task.schedule?.checklist;
  if (steps?.length) details.push("准备 "+steps.filter(step=>step.done).length+"/"+steps.length);
  if (compact && highlighted.value) details.push("今日重点");
  if (!compact && planDate && planDate !== task.dueDate) details.push("计划 " + shortDateLabel(planDate, today, true));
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
    if (at && at >= today + " " + now && (!waitingUntil || waitingUntil < at)) details.push(at.replace(today + " ", "") + " 提醒");
  }
  if (repeat && !compact) details.push(repeatLabel(repeat));
  if (props.remindersOn === false && (hasReminderTime(task) || snooze)) details.push("提醒已关闭");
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
function toggleHighlight() {
  const expected = highlighted.value ? undefined : props.today;
  rememberTrigger(() => props.task.schedule?.focusDate === expected);
  emit("highlight");
  // A full highlight quota has no save or lock transition.
  if (!props.locked) nextTick(() => { if (!props.locked && pendingFocus) clearPendingFocus(); });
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
  linkError.value = "";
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

// A new calendar day can move an edited row within Today's keyed list.
// DOM moves can fire blur even though the person has not ended the edit.
let dayReordering = false;
watch(() => props.today, () => {
  const target = editor.value;
  if (!target || document.activeElement !== target) return;
  const { selectionStart, selectionEnd, selectionDirection } = target;
  dayReordering = true;
  nextTick(() => {
    dayReordering = false;
    if (target.isConnected && document.activeElement === document.body && !target.disabled) {
      target.focus({ preventScroll: true });
      target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    }
  });
});

async function startEditing() {
  draft.value = props.task.title;
  editing.value = props.task;
  emit("editing", prepareTitleEdit);
  closeMenu();
  await nextTick();
  editor.value?.focus();
  editor.value?.select();
}

function finishEditing(focusTitle = false) {
  editing.value = null;
  emit("editing", null);
  saving.value = false;
  if (focusTitle) nextTick(() => titleButton.value?.focus());
}

onBeforeUnmount(() => {
  if (pendingFocus) clearPendingFocus();
  clearEditPress();
  if (editing.value) emit("editing", null);
});

function prepareTitleEdit(): TitleEdit | null {
  if (!editing.value || saving.value || composing.value || props.locked) return null;
  const title = draft.value.trim();
  const expected = editing.value;
  if (title && title !== expected.title) saving.value = true;
  return { expected, title, finish: () => finishEditing() };
}

function save(focusTitle = false) {
  const edit = prepareTitleEdit();
  if (!edit) return;
  if (!edit.title || edit.title === edit.expected.title) finishEditing(focusTitle);
  else emit("rename", edit.expected, edit.title, () => finishEditing(focusTitle));
}

// Let a real checkbox activation happen before the title editor loses focus.
// The press itself does not save anything, and a cancelled gesture keeps the draft.
interface EditPress {
  pointerId: number;
  editor: HTMLTextAreaElement;
  checkbox: HTMLInputElement;
  listeners: AbortController;
  released: boolean;
  cancelled: boolean;
}
let editPress: EditPress | null = null;

function clearEditPress() {
  editPress?.listeners.abort();
  editPress = null;
}
function cancelEditPress(press: EditPress) {
  press.cancelled = true;
  press.listeners.abort();
}
function keepEditorFocus(event: PointerEvent) {
  if (!event.isPrimary) {
    if (editPress) cancelEditPress(editPress);
    return;
  }
  clearEditPress();
  const active = document.activeElement;
  const checkbox = event.currentTarget;
  if (props.locked || props.compact || event.button !== 0 || !(checkbox instanceof HTMLInputElement) ||
      !(active instanceof HTMLTextAreaElement) || !active.classList.contains("task-title-editor")) return;
  event.preventDefault();

  const press: EditPress = {
    pointerId: event.pointerId, editor: active, checkbox,
    listeners: new AbortController(), released: false, cancelled: false,
  };
  editPress = press;
  const options = { signal: press.listeners.signal, capture: true };
  const cancel = () => cancelEditPress(press);
  // A touch can retain implicit capture after moving away. Check the physical
  // hit rather than trusting its event target, including the release.
  const stillOnCheckbox = (pointer: PointerEvent) =>
    document.elementFromPoint(pointer.clientX, pointer.clientY) === press.checkbox;
  document.addEventListener("pointermove", pointer => {
    if (pointer.pointerId === press.pointerId && !stillOnCheckbox(pointer)) cancel();
  }, options);
  document.addEventListener("pointerup", pointer => {
    if (pointer.pointerId !== press.pointerId) return;
    press.released = stillOnCheckbox(pointer);
    press.listeners.abort();
  }, options);
  document.addEventListener("pointercancel", pointer => {
    if (pointer.pointerId === press.pointerId) cancel();
  }, options);
  document.addEventListener("pointerdown", pointer => {
    if (pointer.pointerId !== press.pointerId) cancel();
  }, options);
  document.addEventListener("scroll", cancel, options);
  document.addEventListener("keydown", key => { if (key.key === "Escape") cancel(); }, options);
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancel(); }, options);
  window.addEventListener("blur", cancel, { signal: press.listeners.signal });
}
function keepEditorMouseFocus(event: MouseEvent) {
  if (event.button === 0 && editPress?.checkbox === event.currentTarget) event.preventDefault();
}
function leaveEditPress(event: PointerEvent) {
  if (editPress?.pointerId === event.pointerId && !editPress.released) cancelEditPress(editPress);
}
let checkboxActivation: EditCheckboxActivation | undefined;
function checkActivation(event: MouseEvent) {
  checkboxActivation = undefined;
  const press = editPress;
  clearEditPress();
  // Keyboard and assistive-technology activation do not require a pointer press.
  if (event.detail && press && (!press.released || press.cancelled ||
      press.checkbox !== event.currentTarget || !press.editor.isConnected)) {
    event.preventDefault();
  } else if (event.detail && press && !event.defaultPrevented) {
    checkboxActivation = { checkbox: press.checkbox, bounds: press.checkbox.getBoundingClientRect(), at: performance.now() };
  }
}

function complete(event: Event) {
  const target = event.target as HTMLInputElement;
  // Keep the native checkbox in its last committed state until SQLite confirms.
  target.checked = props.task.completed;
  const activation = checkboxActivation;
  checkboxActivation = undefined;
  emit("complete", !props.task.completed, activation);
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
    <div class="task-main" :class="{ starable: canHighlight && !compact }">
      <input :key="checkKey" type="checkbox" class="task-check" :checked="task.completed" :disabled="locked"
        :aria-label="(task.completed ? '恢复：' : '完成：') + task.title"
        @pointerdown="keepEditorFocus" @mousedown="keepEditorMouseFocus" @pointerleave="leaveEditPress"
        @click="checkActivation" @change="complete" />
      <div class="title-cell" :class="{ 'compact-title': compact }">
        <FocusTitle v-if="compact" :title="link?.title ?? task.title" :enabled="!!marqueeTitles" :locked="locked"
          :preview-open="!!previewOpen" @preview="emit('preview', $event)" />
        <textarea v-else-if="editing" ref="editor" class="task-title-editor" v-model="draft" rows="2" maxlength="2000" aria-label="修改任务标题"
          :disabled="saving || locked" @keydown="keydown" @compositionstart="composing = true"
          @compositionend="composing = false" @blur="!dayReordering && save()" />
        <button v-else ref="titleButton" type="button" class="task-title" :disabled="locked"
          :aria-label="'修改：' + task.title" @click="startEditing"><UiIcon v-if="scene" class="task-scene" :name="scene" :size="15"/>{{ link?.title ?? task.title }}<UiIcon
            v-if="task.priority === 'high' || task.priority === 'low'" class="priority-flag"
            :class="task.priority" name="flag" :size="14" /></button>
      </div>
      <DateControl :value="task.dueDate" :time="task.dueTime" :today="today" :now="now" :completed="task.completed" :disabled="locked"
        :label="'调整日期 ' + task.title" @change="reschedule" />
      <button v-if="canHighlight && !compact" class="star-task" type="button"
        :aria-label="(highlighted ? '取消今日重点：' : '设为今日重点：') + task.title" :aria-pressed="highlighted"
        :title="highlighted ? '取消今日重点' : '设为今日重点（最多三项）'" :disabled="locked" @click="toggleHighlight">
        <UiIcon name="star" :size="17" />
      </button>
      <button ref="menuTrigger" class="more-row" type="button" :aria-label="'任务操作：' + task.title" aria-haspopup="dialog" :aria-expanded="menu"
        :title="(priorityLabels[task.priority] ?? priorityLabels.normal) + '优先级 · 任务操作'"
        :disabled="locked" @click="menu ? closeMenu() : menu = true"><UiIcon name="ellipsis" :size="20" /></button>
    </div>
    <button v-if="summary" class="schedule-summary" :title="summary" :disabled="locked" :aria-label="'查看安排：'+task.title"
      :aria-description="summary"
      @click="emit('schedule')"><UiIcon :name="summaryIcon" :size="13"/>{{ summary }}</button>
    <AnchoredPopover v-if="menu && menuTrigger" :anchor="menuTrigger" label="任务选项" :width="deleting ? 246 : 222" @dismiss="closeMenu">
      <div v-if="!deleting" class="task-menu" @keydown="navigateMenu">
        <div class="priority-options" role="group" aria-label="优先级">
          <button v-for="priority in priorities" :key="priority" type="button"
            :data-initial-focus="task.priority === priority ? '' : undefined"
            :aria-label="'优先级：' + priorityLabels[priority]" :aria-pressed="task.priority === priority" @click="changePriority(priority)">
            <UiIcon name="flag" class="priority-flag" :class="priority" :size="14" />
            {{ priorityLabels[priority] }}
          </button>
        </div>
        <button v-if="link" type="button" :title="link.url" :disabled="locked" @click="visitLink">
          <UiIcon name="link"/><span class="link-host">打开网页 · {{ link.host }}</span>
        </button>
        <span v-if="linkError" role="alert">{{ linkError }}</span>
        <template v-if="!task.completed">
          <button v-if="compact && canHighlight" type="button" @click="closeMenu(true); emit('highlight')">
            <UiIcon name="star" />{{ highlighted ? '取消今日重点' : '设为今日重点' }}
          </button>
          <button type="button" @click="closeMenu(true); emit('schedule')"><UiIcon name="calendar-check" />计划与提醒…</button>
          <button v-if="!compact" type="button" @click="closeMenu(true); emit('automation')"><UiIcon name="route" />自定义操作…</button>
          <button v-if="task.schedule?.repeat" type="button" @click="closeMenu(true); emit('skip')"><UiIcon name="repeat" />跳过本次</button>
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
.task-scene { margin-right: 5px; color:var(--brand-ink); vertical-align:-2px; }
.task-row { position: relative; padding: 2px 0; }
.task-row::after {
  content: ""; position: absolute; inset: auto 0 0 31px; height: 1px; background: var(--line);
}
.task-main {
  display: grid; grid-template-columns: 24px minmax(0, 1fr) 26px;
  column-gap: 5px; align-items: start;
}
.task-main.starable { grid-template-columns: 24px minmax(0, 1fr) 25px 26px; }
.task-row:not(.focus-row) .date-control { grid-area: 2 / 2 / 3 / -1; justify-items: start; }
.task-row:not(.focus-row) :deep(.date-button) {
  min-height: 22px; padding: 0 2px 3px; font-size: 12px;
}
.task-main :focus-visible { outline-offset: 0; }
.star-task { height: 25px; padding: 0; display: grid; place-items: center; color: var(--control-border); }
.star-task[aria-pressed=true] { color: light-dark(#a15d00, #ffc653); }
.star-task[aria-pressed=true] svg { fill: light-dark(#ffc547, #ffc653); }
@media (hover: hover) {
  .star-task[aria-pressed=false]:hover { color: var(--brand); }
}
.task-main .task-check { justify-self: center; margin: 4px 0 0; width: 18px; height: 18px; }
.title-cell { min-width: 0; font-size: 14px; font-weight: 500; line-height: 19px; }
.task-title {
  width: 100%; min-height: 25px; padding: 3px 2px; text-align: left;
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.task-title:hover:not(:disabled) { color: var(--accent); }
.completed .task-title { color: var(--muted); text-decoration: line-through; }
textarea { resize: vertical; min-height: 42px; width: 100%; padding: 4px; background: var(--field); }
.more-row {
  display: grid; place-items: center; height: 25px; padding: 0; color: var(--muted);
}
.more-row[aria-expanded="true"] { background: var(--soft); color: var(--text); }
.focus-row { padding-block: 6px; }
.focus-row .task-main { grid-template-columns: 24px minmax(0, 1fr) auto 26px; align-items: center; }
.focus-row .task-check { margin-top: 0; }
.focus-row .more-row { height: 30px; }
.schedule-summary .ui-icon { margin-inline-end: 4px; vertical-align: -2px; }
.schedule-summary {
  margin-left: 28px; max-width: calc(100% - 33px); padding: 2px 3px 3px; text-align: left;
  font-size: 12px; line-height: 1.35; font-variant-numeric: tabular-nums; color: var(--focus);
  overflow-wrap: anywhere;
}
.focus-row:has(.schedule-summary) { padding-block: 0; }
.focus-row .schedule-summary {
  display: block; padding-block: 0 2px; line-height: 15px; margin-top: -2px;
  white-space: nowrap; text-overflow: ellipsis; overflow: hidden;
}
.focus-row .title-cell { padding-inline: 2px; }
.priority-flag.high { color: light-dark(#c83c24, #ff9a8b); }
.priority-flag.normal { color: var(--brand-ink); }
.priority-flag.low { color: var(--muted); }
.task-title .priority-flag { margin-left: 4px; vertical-align: -2px; }
.link-host { min-width: 0; overflow-wrap: anywhere; text-align: left; }
.task-menu button {
  display: flex; align-items: center; gap: 11px; width: 100%; min-height: 33px;
  padding: 6px 9px; font-size: 13px; text-align: left;
}
.priority-options { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 3px;
  padding: 3px; margin-bottom: 5px; border-radius: var(--radius-group); background: var(--soft); }
.priority-options button { justify-content: center; padding: 4px 0; min-height: 30px; font-size: 13px; gap: 3px; }
.task-menu button:not(.delete-option) > svg:not(.priority-flag) { color: var(--muted); }
.priority-options button[aria-pressed="true"] { background: var(--tint); font-weight: 550; }

.delete-option { color: var(--danger); }
.delete-confirm { padding: 9px 5px 5px; }
.delete-question { display: block; font-size: 16px; text-align: center; margin-bottom: 16px; }
.delete-actions { display: flex; gap: 9px; }
.delete-actions button {
  flex: 1; padding: 8px; background: var(--soft);
  border: 1px solid var(--line); font-weight: 540;
}
.delete-actions .danger-button {
  color: var(--danger); background: var(--error-surface);
  border-color: color-mix(in srgb, var(--danger) 16%, transparent);
}
.delete-actions button:not(:disabled):hover { border-color: currentColor; }
</style>
