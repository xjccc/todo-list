<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import { isDialogDragTarget } from "./dialogDrag";
import { useWindowIdle } from "./useWindowIdle";
import SettingsPanel from "./SettingsPanel.vue";
import AiPanel from "./AiPanel.vue";
import { defaultDisplay, focusLabels, snapCorners } from "./preferences";
import type { PreferencesState, ViewMode, FocusMode, Theme, Surface } from "./preferences";
import type { UpdateStatus } from "./update";
import type { AiAction } from "./assistant";
import DateControl from "./DateControl.vue";
import TaskRow from "./TaskRow.vue";
import { taskAfterRename, type EditCheckboxActivation, type PrepareTitleEdit } from "./taskTitleEdit";
import ScheduleDialog from "./ScheduleDialog.vue";
import BatchPreview from "./BatchPreview.vue";
import DailyPicks from "./DailyPicks.vue";
import SmartStrip from "./SmartStrip.vue";
import ReminderCenter from "./ReminderCenter.vue";
import AutomationCenter from "./AutomationCenter.vue";
import SlashCommands from "./SlashCommands.vue";
import { handleSlashPaste, parseSlashCommand, useSlashCommands } from "./slashCommands";
import { automation } from "./automation";
import YunxiaoLoginPrompt from "./YunxiaoLoginPrompt.vue";
import { useActionResults } from "./actionResults";
import { useEntry, duplicateOf, scheduleFor } from "./useEntry";
import { recordLead } from "./habits";
import type { Entry } from "./entryRules";
import { getBatchPaste } from "./quickDeadline";
import { alarmLabel, sceneIcon, taskIcon as entryIcon } from "./intent";
import CompletedSection from "./CompletedSection.vue";
import FocusTitle from "./FocusTitle.vue";
import FocusControls from "./FocusControls.vue";
import BackupDialog from "./BackupDialog.vue";
import { sameRestoreSnapshot } from "./backupPreview";
import UiIcon from "./UiIcon.vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import { desktop } from "./desktop";
import { focusReminder, readReminders, setReminders } from "./reminders";
import { hasReminderTime } from "./reminderStatus";
import { shortcutApi, type ShortcutStatus } from "./shortcut";
import { looksLikeLink, suggestedLink, webLink } from "./taskLink";
import { startBug, takeBugPaste, yunxiaoType, type BugStart } from "./yunxiao";
import QuickYunxiao from "./QuickYunxiao.vue";
import { useActivationGuard } from "./useActivationGuard";
import type { WindowMaterial } from "./desktop";
import { isCompositionKey, isOverdue, localDay, localTime, nextDay, operationId, unfinished, focusedTasks, shortDateLabel, priorityLabels, validDeadline } from "./tasks";
import { backlog, countdown, forToday, type Backup, type Deadline, type ListView, type Mutation, type NewTask, type Schedule, type Snapshot, type Task } from "./tasks";

interface CompletionIntent {
  expected: Task;
  completed: boolean;
  activation?: EditCheckboxActivation;
}

interface Pending {
  id: string;
  day: string;
  operation: Mutation;
  done: () => void;
  onConflict?: () => void;
  completeAfterRename?: CompletionIntent;
}

const available = desktop.available();
// Each IPC result replaces the complete snapshot. Keep nested records plain
// so an expected task can be sent back unchanged for conflict detection.
const tasks = shallowRef<Task[]>([]);
const today = ref(localDay());
const now = ref(localTime());
const view = ref<ListView>("all");
const center = ref(false);
const automationTask = ref<string | null>(null);
const automationPrompt = ref<string>();
const automationCommand = ref<string>();
const waitingCommand = ref<string>();
function openCommand(command: string) {
  if (locked.value || composing.value || automationTask.value !== null || aiPanel.value || settingsPanel.value
    || hasRowEdits.value || smart.reviewing || document.querySelector("dialog[open]") || !parseSlashCommand(command)) return false;
  automationCommand.value = command;
  openAutomation();
  return true;
}
function draftWebOperation(prompt: string) {
  if (locked.value || automationTask.value !== null) return;
  automationPrompt.value = prompt;
  openAutomation();
}
const automationCenter = ref<InstanceType<typeof AutomationCenter>>();
const initialConnections = ref(false);
function openAutomation(taskId = "") {
  if (menu.value) dismissMenu(true);
  // A native close can leave a draft or an in-flight save in the existing dialog.
  if (automationCenter.value?.resume(taskId)) return;
  automationTask.value = taskId;
}
const { summary: actionResult, refresh: refreshResults, invalidate: invalidateResults, dismiss: dismissResults, loginSignals, markResumed } = useActionResults();
const loginPrompt = ref<InstanceType<typeof YunxiaoLoginPrompt>>();
const pendingActions = ref(0);
let pendingCheck = 0;
async function checkPendingActions() {
  if (!available || !loaded.value || document.hidden || automationTask.value !== null) return;
  void refreshResults();
  if (compact.value) return;
  const generation = ++pendingCheck;
  try {
    const count = await automation.pending();
    if (generation === pendingCheck) pendingActions.value = count;
  } catch { /* The execution center surfaces read errors when opened. */ }
}
watch(automationTask, id => {
  if (id !== null) return;
  automationPrompt.value = undefined;
  automationCommand.value = undefined;
  initialConnections.value = false;
  void checkPendingActions();
});
watch(() => automationTask.value !== null, expanded => {
  if (compact.value) void desktop.settingsWindow(expanded).catch(error => { issue.value = String(error); });
});
const scheduling = shallowRef<Task | null>(null);
const scheduleConflict = ref("");
const scheduleVersion = ref(0);
const batchText = ref("");
const expandedBacklog = ref(false);
const snoozes = shallowRef(new Map<string, string>());
const remindersOn = ref<boolean | null>(null);
const savedReminderIds = shallowRef<string[]>([]);
const showCompleted = ref(false);
const showCompactCompleted = ref(false);
const compactFinished = ref<HTMLUListElement>();
watch(showCompactCompleted, show => {
  if (show) compactFinished.value?.querySelector("input")?.scrollIntoView({block:"nearest"});
}, {flush:"post"});
const renameDialog = ref<HTMLDialogElement>();
const renameConflict = shallowRef<{ draft: string; current?: Task } | null>(null);
const clearDialog = ref<HTMLDialogElement>();
const clearPreview = shallowRef<Task[] | null>(null);
const undoButton = ref<HTMLButtonElement>();
const { scrolling, onScroll } = useScrollActivity();
const input = ref<HTMLInputElement>();
const draft = ref("");
const draftType = computed(() => yunxiaoType(draft.value.trim()));
const draftPage = computed(() => webLink(draft.value.trim()));
const draftLink = computed(() => draftType.value || draftPage.value ? draft.value.trim() : "");
const linkInput = computed(() => !!draftLink.value || looksLikeLink(draft.value));
const correction = computed(() => draftLink.value ? undefined : suggestedLink(draft.value));
const openingLink = ref(false);
const pastedBug = ref("");
const bugPanel = ref<InstanceType<typeof QuickYunxiao>>();
const linkFailed = ref(false);
const { locked: linkGuarded, guard: guardLink } = useActivationGuard();
const customDeadline = ref<Deadline | null>(null);
const keepOriginal = ref(false);
const chosenLead = ref<number>();
watch(draft, value => {
  if (value.trim() !== pastedBug.value) pastedBug.value = "";
  linkFailed.value = false;
  keepOriginal.value = false;
  chosenLead.value = undefined;
  if (!value.trim()) customDeadline.value = null;
}, { flush: "sync" });
const composing = ref(false);
const slash = useSlashCommands(draft, command => {
  if (!openCommand(command)) return;
  smart.suspend();
  draft.value = "";
});
const smart = useEntry(draft, composing, keepOriginal, () => new Date(today.value + "T" + now.value),
  () => !/^[/／]/.test(draft.value.trimStart()) && !linkInput.value && !locked.value && !aiPanel.value && !settingsPanel.value && !batchText.value &&
    !center.value && automationTask.value === null && !scheduling.value && !compact.value && !customDeadline.value && !chosenLead.value);
const parsed = computed(() => slash.open || linkInput.value ? null : smart.entry);
const duplicate = computed(() => smart.needsBoundaryReview ? undefined : duplicateOf(tasks.value,parsed.value?.title ?? draft.value.trim()));
const draftDeadline = computed<Deadline>(() => customDeadline.value ?? {
  dueDate: parsed.value ? parsed.value.dueDate : today.value,
  dueTime: parsed.value?.dueTime ?? null,
});
const offeredLead = computed(() => {
  const entry = parsed.value;
  if (!entry?.dueTime || entry.schedule?.remindBefore || customDeadline.value || smart.edited) return;
  return chosenLead.value ?? smart.suggest(entry, today.value, now.value);
});
const draftAdvance = computed(() => draftDeadline.value.dueTime ? parsed.value?.schedule?.remindBefore ?? chosenLead.value : undefined);
const previewEntry = computed<Entry|null>(() => parsed.value && ({
  ...parsed.value,...draftDeadline.value,schedule:scheduleFor(parsed.value,draftAdvance.value),
}));
function editEntry(value: Entry) {
  customDeadline.value = null;
  chosenLead.value = undefined;
  smart.edit(value);
  focusInput();
}
function toggleLead() {
  smart.suspend();
  chosenLead.value = chosenLead.value ? undefined : offeredLead.value;
  focusInput();
}
const draftAlarm = computed(() => {
  const { dueDate, dueTime } = draftDeadline.value;
  if (!draftAdvance.value || !dueDate || !dueTime) return "";
  return alarmLabel(dueDate, dueTime, draftAdvance.value, today.value, now.value);
});
const loaded = ref(false);
const loading = ref(false);
const busy = ref(false);
const pending = shallowRef<Pending | { bug: BugStart; source: string } | null>(null);
const savingBug = computed(() => !!pending.value && "bug" in pending.value);
const issue = ref("");
const notice = ref("");
// A successful write can return before the new reminder-setting read. Do not
// turn a previous false value into a claim about the current saved task.
const reminderOffNotice = computed(() => remindersOn.value === false &&
  tasks.value.some(task => savedReminderIds.value.includes(task.id) && hasReminderTime(task)));
const noticeText = computed(() => {
  if (!reminderOffNotice.value) return notice.value;
  return notice.value ? notice.value + " · 到期提醒已关闭" : "已保存，提醒未开启";
});
function checkSavedReminders(ids: string[]) {
  savedReminderIds.value = tasks.value.filter(task => ids.includes(task.id) && hasReminderTime(task)).map(task => task.id);
}
// A later snapshot from another window can invalidate a just-saved task.
// Once invalidated, a future edit to that task is not part of this save.
watch(tasks, () => {
  if (savedReminderIds.value.length) checkSavedReminders(savedReminderIds.value);
}, { flush: "sync" });
const aiSavedMessage = "已确认写入 AI 建议";
watch(notice, (message, _, onCleanup) => {
  if (message !== aiSavedMessage) return;
  const timer = window.setTimeout(() => { if (notice.value === message) notice.value = ""; }, 3000);
  onCleanup(() => window.clearTimeout(timer));
});
const editWarning = ref("");
const undo = shallowRef<Mutation | null>(null);
const pinned = ref(false);
const prefs = ref<PreferencesState>({display:{...defaultDisplay},launchAtLogin:null});
const settingsPanel=ref(false);
const settingsView = ref<InstanceType<typeof SettingsPanel>>();
const appearancePreview = ref<{ theme: Theme; surface: Surface } | null>(null);
const appearance = computed(() => appearancePreview.value ?? prefs.value.display);
function previewAppearance(theme: Theme, surface: Surface) {
  appearancePreview.value = { theme, surface };
}
type SettingsTab = "display" | "ai" | "about" | "backup";
const settingsTab = ref<SettingsTab>("display");
const updateStatus=ref<UpdateStatus|null>(null);
const rowEdits = ref(new Map<string, PrepareTitleEdit>());
function setRowEditing(id: string, prepare: PrepareTitleEdit | null) {
  if (prepare) rowEdits.value.set(id, prepare);
  else rowEdits.value.delete(id);
}
const hasRowEdits=computed(()=>rowEdits.value.size>0);
const hasDraft = computed(() => !!waitingCommand.value || center.value || automationTask.value !== null || hasRowEdits.value || !!draft.value.trim() || composing.value || !!scheduling.value || !!batchText.value);
watch([hasRowEdits, hasDraft], () => { editWarning.value = ""; });
let updatePolling=false;
let initialUpdateCheck=false;
async function pollUpdate(startup=false){
  if(!available||updatePolling)return;
  updatePolling=true;
  try{
    updateStatus.value=await desktop.updateStatus();
    if(startup&&!initialUpdateCheck){
      initialUpdateCheck=true;
      if(updateStatus.value.enabled&&updateStatus.value.autoCheck)void desktop.checkUpdate().then(s=>{updateStatus.value=s;}).catch(()=>{});
    }
  }catch{/* Native update service is optional, offline checklist remains usable. */}
  finally{updatePolling=false;}
}
function openUpdateSettings(){openSettings("about");}

const aiPanel = ref(false);
function compactMode() {
  return ["compact", "edge"].includes(prefs.value.display.mode);
}
const compact = computed(() => compactMode() && !settingsPanel.value && !aiPanel.value);
const edge = computed(()=>compact.value && prefs.value.display.mode==="edge");
const modeBusy = ref(false);
const visibleFocusItems = computed(()=>edge.value?focusItems.value.slice(0,1):focusItems.value);
const previewId=ref<string|null>(null);
const previewTask=computed(()=>previewId.value ? visibleFocusItems.value.find(task=>task.id===previewId.value)
  ?? (expandedBacklog.value ? overdueTasks.value.find(task=>task.id===previewId.value) : undefined) : undefined);
const previewBody=ref<HTMLElement>();
let previewTrigger:HTMLElement|null=null;
async function openTitlePreview(task:Task,trigger:HTMLElement){
  if(locked.value)return;
  previewTrigger=trigger;previewId.value=task.id;
  await nextTick();previewBody.value?.focus();
}
async function closeTitlePreview(restoreFocus=true){
  const previous=previewTrigger;
  previewId.value=null;previewTrigger=null;
  if(restoreFocus){await nextTick();if(previous?.isConnected)previous.focus();}
}
async function openFullTask(){
  const id=previewId.value;
  if(!id||locked.value)return;
  await switchDisplay("full");
  if(prefs.value.display.mode!=="full")return;
  await closeTitlePreview(false);
  view.value="all";await nextTick();
  focusTaskTitle(id);
}

function focusTaskTitle(id?: string) {
  const row = Array.from(document.querySelectorAll<HTMLElement>("[data-task-id]")).find(item => item.dataset.taskId === id);
  const title=row?.querySelector<HTMLElement>(".task-title");
  row?.scrollIntoView({block:"nearest"});
  if (title) title.focus({preventScroll:true});
  else input.value?.focus();
}
watch(()=>updateStatus.value?.phase,phase=>{if(phase==="installing")void closeTitlePreview(false);});
function previewEscape(event:KeyboardEvent){
  if(previewId.value!==null&&event.key==="Escape"){event.preventDefault();event.stopPropagation();void closeTitlePreview();}
}
function trapPreview(event:KeyboardEvent){
  if(event.key!=="Tab")return;
  const focusable=Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("button:not(:disabled),[tabindex=\"0\"]"));
  if(!focusable.length)return;
  const first=focusable[0],last=focusable[focusable.length-1];
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
}
watch(()=>[compact.value,previewTask.value?.id] as const,([isCompact,id])=>{
  if(previewId.value&&(!isCompact||!id))void closeTitlePreview(false);
});
async function switchDisplay(mode:ViewMode,focus:FocusMode=prefs.value.display.focus) {
  if(modeBusy.value||locked.value||settingsPanel.value||aiPanel.value||center.value||smart.reviewing)return;
  if(mode !== "full" && hasDraft.value){editWarning.value="请先保存或取消待办草稿，再切换窗口";return;}
  modeBusy.value=true;
  try{await savedPreferences(await desktop.switchDisplay({...prefs.value.display,mode,focus}));menu.value=false;}
  catch(error){issue.value=String(error);}
  finally{modeBusy.value=false;}
}
function dragDialog(event: PointerEvent) {
  if (event.target instanceof Element && isDialogDragTarget(event.target, event.clientY)) dragHeader(event);
}
function dragHeader(event: PointerEvent) {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  if (event.target.closest("button, input, select, textarea")) return;
  // Keep native focus changes so clicking the header still saves an inline edit on blur.
  if (updateStatus.value?.phase === "installing") return;
  void desktop.dragWindow().catch(() => { if (!issue.value) issue.value = "无法移动窗口"; });
}
async function snapWindow(){try{await desktop.snapWindow();}catch(error){issue.value=String(error);}}

const focusItems = computed(()=>focusedTasks(tasks.value,today.value,prefs.value.display,now.value));
function edgeTiming(task: Task) {
  if (task.schedule?.waitingUntil) return "待跟进";
  const remaining = prefs.value.display.focus === "upcoming" && countdown(task, today.value, now.value);
  return remaining || shortDateLabel(task.dueDate, today.value, false, task.dueTime, now.value);
}
const overdueTasks = computed(() => prefs.value.display.focus === "upcoming"
  ? unfinished(tasks.value, today.value, "all").filter(task => backlog(task, today.value, now.value)) : []);
const highlights = computed(() => tasks.value.filter(t => !t.completed && t.schedule?.focusDate === today.value));
const waitingTasks = computed(() => unfinished(tasks.value, today.value, "waiting", now.value));
let menuPoll = false;
// A quick-entry handoff can race an editor opening. Keep the command in
// memory until a new editor can take it, never replacing a current draft.
async function checkMenu() {
  if (!available || menuPoll || composing.value || smart.reviewing || locked.value || showSnapshots.value || hasRowEdits.value || aiPanel.value || previewId.value
    || scheduling.value || batchText.value || settingsView.value?.navigationBlocked || document.querySelector("dialog[open]:not(.actions-center)")) return;
  menuPoll = true;
  try {
    const action = waitingCommand.value ? null : await desktop.menuIntent(automationTask.value !== null);
    if (action?.type === "automation") {
      if (typeof action.command === "string" && parseSlashCommand(action.command)) waitingCommand.value = action.command;
      else issue.value = "快速录入指令无效，请重新输入。";
    }
    if (waitingCommand.value) {
      if (!settingsPanel.value && automationTask.value === null && await idle.expand() && openCommand(waitingCommand.value))
        waitingCommand.value = undefined;
      return;
    }
    if (!action || !await idle.expand()) return;
    menu.value = false;
    if (action.type === "connections") {
      if (automationCenter.value) {
        automationCenter.value.resume(automationTask.value ?? "");
        automationCenter.value.showConnections();
      } else {
        initialConnections.value = true;
        openAutomation();
      }
    } else if (action.type === "settings") {
      if (!settingsPanel.value) openSettings();
    } else if (settingsPanel.value) {
      settingsView.value?.requestClose(action.type === "mode" ? action.mode : undefined);
    } else if (action.type === "mode") {
      await switchDisplay(action.mode);
    }
  } catch { /* Keep the current surface usable if the tray is unavailable. */ }
  finally { menuPoll = false; }
}
let quickEntryPolling = false;
let lastQuickEntryRevision = 0;
let mutationGeneration = 0;
let scheduleRead = 0;
async function refreshReminders() {
  const serial = ++scheduleRead;
  remindersOn.value = null;
  const [delays, enabled] = await Promise.allSettled([desktop.snoozes(), readReminders()]);
  if (serial !== scheduleRead) return;
  snoozes.value = new Map(delays.status === "fulfilled" ? Object.entries(delays.value) : []);
  remindersOn.value = enabled.status === "fulfilled" ? enabled.value : null;
  if (remindersOn.value !== false) savedReminderIds.value = [];
}
async function enableReminders() {
  if (locked.value || !reminderOffNotice.value) return;
  busy.value = true;
  try {
    await setReminders(true);
    ++scheduleRead;
    remindersOn.value = true;
    savedReminderIds.value = [];
    notice.value = undo.value && notice.value ? notice.value + " · 已开启到期和跟进提醒" : "已开启到期和跟进提醒";
    void refreshReminders();
  } catch {
    issue.value = "未能开启提醒，请重试";
  } finally {
    busy.value = false;
  }
}
function canRefreshQuickEntry() {
  return available && loaded.value && !locked.value && !showSnapshots.value && !hasRowEdits.value &&
    !settingsPanel.value && (!aiPanel.value || automationPrompt.value !== undefined) && !previewId.value;
}
async function checkQuickEntry() {
  if (quickEntryPolling || !canRefreshQuickEntry()) return;
  quickEntryPolling = true;
  const generation = mutationGeneration;
  try {
    const revision = await shortcutApi.revision();
    if (revision === lastQuickEntryRevision || !canRefreshQuickEntry() || mutationGeneration !== generation) return;
    const snapshot = await desktop.tasks();
    if (!canRefreshQuickEntry() || mutationGeneration !== generation) return;
    tasks.value = snapshot;
    void refreshReminders();
    // Advance only after the corresponding task refresh succeeds.
    lastQuickEntryRevision = revision;
  } catch { /* Retain the previous snapshot; the next poll retries. */ }
  finally { quickEntryPolling = false; }
}
function openSettings(tab: SettingsTab = "display") {
  if (locked.value || showSnapshots.value) return;
  menu.value = false;
  if (hasRowEdits.value) {
    editWarning.value = "请先完成或取消正在编辑的事项";
    return;
  }
  if (notice.value === aiSavedMessage) dismissNotice();
  settingsTab.value = tab;
  aiPanel.value = false;
  settingsPanel.value = true;
  if (compactMode()) void desktop.settingsWindow(true).catch(error => { issue.value = String(error); });
}

function openAssistant() {
  menu.value = false;
  if (hasRowEdits.value) editWarning.value = "请先完成或取消正在编辑的事项";
  else aiPanel.value = true;
}
async function closeSettings(mode?: ViewMode) {
  if (updateStatus.value?.phase === "installing") return;
  settingsPanel.value = false;
  void smart.refresh();
  void refreshReminders();
  appearancePreview.value = null;
  // A successful switch also restores the native frame expanded for settings.
  if (mode && mode !== prefs.value.display.mode) await switchDisplay(mode);
  if (compactMode()) await desktop.settingsWindow(false).catch(error => { issue.value = String(error); });
  else focusInput();
}
function applyAi(expected: Task[], operations: AiAction[], instruction: string) {
  mutate({type:"applyAi",expected,operations},()=>{
    if (instruction === draft.value && operations.some(action => action.type === "create")) {
      draft.value = "";
    }
    notice.value = aiSavedMessage;
    checkSavedReminders(operations.flatMap(action => {
      if (action.type === "create") return [action.id];
      if (action.type === "split") return action.subtasks.map(task => task.id);
      if (action.type === "reschedule") {
        const before = expected.find(task => task.id === action.id);
        if (before && (before.dueDate !== action.dueDate || (before.dueTime ?? null) !== action.dueTime)) return [action.id];
      }
      return [];
    }));
  });
}
function pickAiDate(dueDate: string, dueTime: string | null) {
  if (!validDeadline(dueDate, dueTime)) return;
  chosenLead.value = undefined;
  customDeadline.value = { dueDate, dueTime };
  focusInput();
}
async function savedPreferences(value:PreferencesState){
  if (prefs.value.display.mode !== value.display.mode && !undo.value) dismissNotice();
  prefs.value=value;
  if(value.display.surface!=="opaque" && opaqueContent.value) {
    opaqueContent.value=false;
    try { localStorage.removeItem(preferenceKey); } catch {}
  }
  try{pinned.value=await desktop.pin();}catch{}
}
const nativeMaterial = ref<WindowMaterial>("opaque");
const windows = computed(() => nativeMaterial.value === "mica" || navigator.platform.startsWith("Win"));
const cycleStatus = shallowRef<ShortcutStatus | null>(null);
const cycleKey = computed(() => cycleStatus.value?.config.key ?? "S");
const windowKeys = computed(() => cycleKey.value ? (windows.value ? "Ctrl+Alt+" : "⌘⌥") + cycleKey.value : "");
const windowAriaKeys = computed(() => cycleKey.value ? (windows.value ? "Control+Alt+" : "Meta+Alt+") + cycleKey.value : undefined);
const cycleTitle = computed(() => {
  const { snapEdge, snapCorner } = prefs.value.display;
  const label = edge.value ? "恢复完整清单" : compact.value ? "缩为单项贴条" : "缩为悬浮窗";
  const target = !edge.value && snapEdge ? " · " + snapCorners[snapCorner] : "";
  return label + target + (windowKeys.value ? " (" + windowKeys.value + ")" : "");
});
function cycleBlocked(fromButton: boolean) {
  return settingsPanel.value || aiPanel.value || previewId.value || showSnapshots.value || locked.value
    || (!fromButton && hasDraft.value) || !!document.querySelector("dialog[open], .anchored-popover");
}
async function cycleWindow(fromButton = false) {
  // Let switchDisplay explain a blocked click. Shortcuts stay silent while typing.
  if (fromButton) {
    dismissMenu();
    await nextTick();
  }
  if (cycleBlocked(fromButton) || !await idle.expand() || cycleBlocked(fromButton)) return;
  await switchDisplay(edge.value ? "full" : compact.value ? "edge" : "compact");
}
async function connectCycle() {
  try {
    cycleStatus.value = await shortcutApi.cycleStatus(() => {
      if (cycleStatus.value?.active) cycleWindow();
    });
  } catch { issue.value = "无法读取窗口快捷键设置，暂用默认组合键。"; }
}
function toggleWindow(event: KeyboardEvent) {
  const primary = windows.value ? event.ctrlKey && !event.metaKey : event.metaKey && !event.ctrlKey;
  const key = cycleKey.value;
  if (!key || !primary || !event.altKey || event.shiftKey || event.code !== (key.length === 1 ? "Key" + key : key)
    || event.defaultPrevented || isCompositionKey(event, composing.value) || event.getModifierState("AltGraph")) return;
  event.preventDefault();
  // A registered OS hotkey may also reach the focused webview.
  if (!event.repeat && !cycleStatus.value?.active) cycleWindow();
}
const preferenceKey = "todo-window-opaque-content-v1";
const opaqueContent = ref(false);
try { opaqueContent.value = localStorage.getItem(preferenceKey) === "yes"; }
catch { /* A blocked preference store must not block the checklist. */ }
const effectiveMaterial = computed(() => {
  const surface = appearance.value.surface;
  const keepOpaque = opaqueContent.value && surface === prefs.value.display.surface;
  return surface === "opaque" || keepOpaque ? "opaque" : nativeMaterial.value;
});

function toggleOpaqueContent() {
  opaqueContent.value = !opaqueContent.value;
  try { localStorage.setItem(preferenceKey, opaqueContent.value ? "yes" : "no"); }
  catch { /* The current window still uses the selected preference. */ }
  menu.value = false;
}
const menu = ref(false);
const menuTrigger = ref<HTMLButtonElement>();
function dismissMenu(restoreFocus = false) {
  menu.value = false;
  if (restoreFocus) menuTrigger.value?.focus();
}
const dayHeading = computed(() => {
  const [year, month, day] = today.value.split("-").map(Number);
  const weekday = new Date(year, month - 1, day).getDay();
  return `${month}月${day}日 周${"日一二三四五六"[weekday]}`;
});
const snapshots = shallowRef<Snapshot[]>([]);
const showSnapshots = ref(false);
const restorePreview = shallowRef<Backup | null>(null);
const restoreCurrent = shallowRef<Task[] | null>(null);
let backupTrigger: HTMLElement | undefined;

const locked = computed(() => renameConflict.value !== null || clearPreview.value !== null || modeBusy.value || updateStatus.value?.phase==="installing" || !loaded.value || loading.value || busy.value || pending.value !== null || restorePreview.value !== null);
const installationBlocked = computed(() => locked.value || showSnapshots.value || hasDraft.value || draftDeadline.value.dueTime !== null ||
  previewId.value !== null || updateStatus.value?.quickEntryBlocked !== false);
const orderedTasks = computed(() => {
  if (view.value === "waiting") return waitingTasks.value;
  if (view.value === "today" && hasRowEdits.value) {
    // Retain an editor that would otherwise leave Today at midnight until the
    // person confirms or cancels their draft; it is not a current highlight.
    return unfinished(tasks.value, today.value, "all", now.value)
      .filter(task => forToday(task, today.value, now.value) || rowEdits.value.has(task.id));
  }
  return unfinished(tasks.value, today.value, view.value, now.value);
});
const todayFocusRows = computed(() => view.value === "today"
  ? orderedTasks.value.filter(task => task.schedule?.focusDate === today.value && forToday(task, today.value, now.value))
  : []);
const visible = computed(() => {
  if (!todayFocusRows.value.length) return orderedTasks.value;
  const highlighted = new Set(todayFocusRows.value.map(task => task.id));
  return [...todayFocusRows.value, ...orderedTasks.value.filter(task => !highlighted.has(task.id))];
});
const allCount = computed(() => tasks.value.filter((task) => !task.completed).length);
const urgent = computed(() => tasks.value.some(task => !task.completed &&
  (task.priority === "high" || isOverdue(task.dueDate, today.value, task.dueTime, now.value))));
const idleBlocked = computed(() => locked.value || settingsPanel.value || aiPanel.value || hasDraft.value ||
  draftDeadline.value.dueDate !== today.value || draftDeadline.value.dueTime !== null ||
  !!previewId.value || showSnapshots.value || menu.value || !!issue.value);
const idle = useWindowIdle(() => prefs.value.display, idleBlocked, message => { issue.value = message; });
const { collapsed, opacity, restoreFailed } = idle;
function clearHistoryResults() {
  // Do not dismiss later, unrelated results or reuse a response from before deletion.
  invalidateResults();
  void refreshResults();
}
function resumedLogin(id: number) {
  markResumed(id);
  if (!notice.value && !undo.value) notice.value = "已请求继续云效操作，请在执行中心核对下一步。";
  void checkPendingActions();
}
const todayCount = computed(() => tasks.value.filter(task => forToday(task, today.value, now.value)).length);
const completed = computed(() => tasks.value.filter((task) => task.completed));
watch(() => completed.value.length, count => {
  if (!count) showCompleted.value = showCompactCompleted.value = false;
});
let clock: number | undefined;
let pendingTimer: number | undefined;

function refreshDay() {
  const current = new Date();
  today.value = localDay(current);
  now.value = localTime(current);
}

function focusInput() { nextTick(() => input.value?.focus()); }

async function load() {
  if (!available || loading.value) return;
  loading.value = true;
  issue.value = "";
  try {
    tasks.value = await desktop.tasks();
    void refreshReminders();
    loaded.value = true;
    void checkPendingActions();
    try { pinned.value = await desktop.pin(); }
    catch (error) { issue.value = String(error); }
    await readMaterial();
    await connectCycle();
    try{ prefs.value=await desktop.preferences(); if(prefs.value.warning)issue.value=prefs.value.warning; }catch{/* Older local client or inaccessible preferences: default safely. */}
    void checkMenu();
    void checkQuickEntry();
    void pollUpdate(true);
  } catch (error) {
    loaded.value = false;
    issue.value = String(error);
  } finally {
    loading.value = false;
  }
  if (loaded.value) focusInput();
}

async function readMaterial() {
  if (!available) return;
  try {
    const material = await desktop.material();
    nativeMaterial.value = material === "liquidGlass" || material === "vibrancy" || material === "mica"
      ? material : "opaque";
  } catch {
    nativeMaterial.value = "opaque";
  }
}

function visitReminder(event: KeyboardEvent) {
  if (event.key !== "F6" || event.defaultPrevented || event.repeat || isCompositionKey(event, composing.value)
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !available) return;
  event.preventDefault();
  void focusReminder().then(focused => {
    if (!focused && !noticeText.value) notice.value = "当前没有到期提醒";
    else if (focused && notice.value === "当前没有到期提醒") notice.value = "";
  }).catch(error => { if (!issue.value) issue.value = String(error); });
}

let lastEditedCheckbox: EditCheckboxActivation | undefined;
function cancelCompletion() {
  lastEditedCheckbox = undefined;
  if (pending.value && "operation" in pending.value) pending.value.completeAfterRename = undefined;
}
function cancelCompletionOnEscape(event: KeyboardEvent) {
  if (event.key === "Escape" && !isCompositionKey(event, false)) cancelCompletion();
}
function onVisibilityChange() {
  refreshDay();
  if (document.hidden) cancelCompletion();
  else void checkPendingActions();
}

function onFocus() {
  idle.cancel();
  refreshDay();
  void checkPendingActions();
  // A WebView may start before native setup completes; re-read on show/focus.
  void readMaterial();
  void checkMenu();
  void checkQuickEntry();
  if (loaded.value && !locked.value && document.activeElement === document.body) focusInput();
}

onMounted(() => {
  if (available && window.innerWidth < 100) void desktop.collapseWindow(false).catch(() => { collapsed.value = true; });
  document.addEventListener("keydown", idle.cancel, true);
  document.addEventListener("pointerdown", idle.cancel, true);
  document.addEventListener("pointerdown", dragDialog, true);
  document.addEventListener("keydown",previewEscape,true);
  document.addEventListener("keydown", cancelCompletionOnEscape, true);
  // A native capture listener does not stamp Vue events before their own handlers.
  document.addEventListener("click", protectEditedCheckbox, true);
  window.addEventListener("blur", cancelCompletion);
  clock = window.setInterval(()=>{refreshDay();void checkMenu();void checkQuickEntry();void pollUpdate(!initialUpdateCheck&&loaded.value);}, 1000);
  window.addEventListener("keydown", toggleWindow);
  window.addEventListener("keydown", visitReminder);
  if (available) pendingTimer = window.setInterval(checkPendingActions, 3000);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibilityChange);
  void load();
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", idle.cancel, true);
  document.removeEventListener("pointerdown", idle.cancel, true);
  document.removeEventListener("pointerdown", dragDialog, true);
  document.removeEventListener("keydown",previewEscape,true);
  document.removeEventListener("keydown", cancelCompletionOnEscape, true);
  document.removeEventListener("click", protectEditedCheckbox, true);
  window.removeEventListener("blur", cancelCompletion);
  cancelCompletion();
  window.clearInterval(clock);
  window.clearInterval(pendingTimer);
  window.removeEventListener("keydown", toggleWindow);
  window.removeEventListener("keydown", visitReminder);
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onVisibilityChange);
});

function linkPastedBug(url: string, token: string, day: string, source?: string) {
  if (locked.value || !source || url !== pastedBug.value || day !== localDay() || composing.value || batchText.value) return;
  mutationGeneration++;
  pending.value = { bug: { token, id: operationId(), operationId: operationId(), day }, source };
  void retry();
}

async function retry() {
  const request = pending.value;
  if (!request || busy.value) return;
  busy.value = true;
  issue.value = "";
  let followUp: Mutation | undefined;
  try {
    if ("bug" in request) {
      await startBug(request.bug, true);
      pending.value = null;
      draft.value = "";
      dismissNotice();
      notice.value = request.source;
      return;
    }
    tasks.value = await desktop.mutate(request.id, request.day, request.operation);
    void refreshReminders();
    pending.value = null;
    refreshDay();
    request.done();
    followUp = completionAfterRename(request);
  } catch(error) {
    // A failed or uncertain rename can be retried with its original receipt,
    // but it must never carry over the previous confirmation to complete a task.
    cancelCompletion();
    const message = String(error);
    if ("bug" in request) {
      if (message.startsWith("YUNXIAO_REJECTED:")) {
        pending.value = null;
        issue.value = message.slice("YUNXIAO_REJECTED:".length).trim() || `未建待办，请重新核对云效${draftType.value}。`;
      } else {
        issue.value = "联动回执未确认，请重试原请求，不会重复创建。";
      }
      return;
    }
    const stalePlan = request.operation.type === "applyAi" && message.startsWith("AI_PLAN_REJECTED:");
    const staleTask = message.startsWith("TASK_CONFLICT:");
    const batchRejected = request.operation.type === "createBatch" && message.startsWith("BATCH_REJECTED:");
    if (stalePlan || staleTask || batchRejected) {
      // A conflict rolls back the entire mutation. Other failures keep the original receipt.
      pending.value = null;
      if (staleTask) dismissNotice();
      issue.value = message.replace("AI_PLAN_REJECTED: ", "AI 草案未写入：").replace("TASK_CONFLICT: ", "").replace("BATCH_REJECTED: ", "");
      if (!batchRejected) {
        try { tasks.value = await desktop.tasks(); void refreshReminders(); } catch { loaded.value = false; }
      }
      if (staleTask) request.onConflict?.();
    } else { issue.value = message; }
  } finally {
    busy.value = false;
    if ("bug" in request && !pending.value) void checkQuickEntry();
  }
  if (followUp) mutate(followUp);
}

function completionAfterRename(request: Pending): Mutation | undefined {
  const intent = request.completeAfterRename;
  if (!intent || request.operation.type !== "rename") return;
  const { expected, completed } = intent;
  const rename = request.operation;
  const current = tasks.value.find(task => task.id === expected.id);
  const sameRow = rename.id === expected.id;
  const expectedNow = sameRow ? taskAfterRename(rename.expected, rename.title) : expected;
  if (!current || request.day !== today.value ||
      (sameRow && JSON.stringify(rename.expected) !== JSON.stringify(expected)) ||
      JSON.stringify(current) !== JSON.stringify(expectedNow)) {
    issue.value = "标题已保存；目标待办已变化，请核对后重新勾选。";
    return;
  }
  lastEditedCheckbox = intent.activation;
  return { type: "complete", id: current.id, expected: current, completed };
}

function mutate(operation: Mutation, done: (id: string) => void = () => {}, onConflict?: () => void,
    completeAfterRename?: CompletionIntent) {
  if (locked.value) return;
  editWarning.value = "";
  mutationGeneration++;
  refreshDay();
  const id = operationId();
  pending.value = {
    id, day: today.value, operation, onConflict, completeAfterRename, done: () => {
      dismissNotice();
      done(id);
    },
  };
  void retry();
}

// A web excerpt is literal task data. Do not run it through slash commands,
// date recognition, or the current input field.
function createWebTodo(title: string) {
  if (automationTask.value === null || locked.value || !title.trim() || Array.from(title).length > 120) return;
  automationTask.value = null;
  mutate({type:"create", id:operationId(), title, dueDate:null, dueTime:null}, () => {
    notice.value = "已从网页资料创建待办";
  });
}

function renameTask(expected: Task, title: string, finish?: () => void, completeAfterRename?: CompletionIntent) {
  mutate({type: "rename", id: expected.id, expected, title}, finish, () => {
    // A row can disappear or move between lists during the reload. Keep the
    // draft above the row and require a fresh decision before another write.
    finish?.();
    const current = loaded.value ? tasks.value.find(item => item.id === expected.id) : undefined;
    if (loaded.value) issue.value = "";
    if (current?.title === title) return;
    renameConflict.value = { draft: title, current };
    nextTick(() => renameDialog.value?.showModal());
  }, completeAfterRename);
}

function resolveRename(useDraft: boolean) {
  const conflict = renameConflict.value;
  renameDialog.value?.close();
  renameConflict.value = null;
  const restoreFocus = () => { void nextTick(() => focusTaskTitle(conflict?.current?.id)); };
  if (useDraft && conflict?.current) renameTask(conflict.current, conflict.draft, restoreFocus);
  else restoreFocus();
}

function setCompleted(expected: Task, completed: boolean) {
  mutate({ type: "complete", id: expected.id, expected, completed });
}

function correctLink() {
  if (!correction.value || composing.value || locked.value || linkGuarded.value) return;
  guardLink();
  draft.value = correction.value;
  focusInput();
}

async function showDraftLink() {
  const link = draftLink.value;
  if (!link || composing.value || locked.value || openingLink.value || linkGuarded.value) return;
  openingLink.value = true;
  linkFailed.value = false;
  guardLink();
  try {
    await shortcutApi.showLink(link);
  } catch {
    if (draftLink.value === link) linkFailed.value = true;
  } finally {
    openingLink.value = false;
  }
}

function protectEditedCheckbox(event: MouseEvent) {
  const previous = lastEditedCheckbox;
  if (!previous) return;
  const target = event.target;
  const { left, right, top, bottom } = previous.bounds;
  // A rapid second press in the old checkbox's hit area can land on
  // a different row after the just-completed row disappears. Do not
  // interpret this repeated gesture as confirmation of the new row.
  if (event.detail && target instanceof HTMLInputElement && target.classList.contains("task-check") &&
      target !== previous.checkbox && (event.detail > 1 || performance.now() - previous.at <= 500) &&
      event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) {
    event.preventDefault();
    return;
  }
  lastEditedCheckbox = undefined;
}

function completeWithTitleEdit(expected: Task, completed: boolean, activation?: EditCheckboxActivation) {
  if (locked.value) return;
  if (!hasRowEdits.value) {
    setCompleted(expected, completed);
    return;
  }
  // Only a single, ready editor can participate in this explicit activation.
  const edit = rowEdits.value.size === 1 ? rowEdits.value.values().next().value?.() : null;
  if (!edit) {
    editWarning.value = "请先完成或取消正在编辑的事项";
    return;
  }
  if (!edit.title || edit.title === edit.expected.title) {
    edit.finish();
    lastEditedCheckbox = activation;
    setCompleted(expected, completed);
  } else {
    renameTask(edit.expected, edit.title, edit.finish, { expected, completed, activation });
  }
}

function draftKey(event: KeyboardEvent) {
  if (isCompositionKey(event, composing.value)) return;
  if (!locked.value && slash.keydown(event)) return;
  if (event.key === "Enter") create(event);
}

function create(event?: KeyboardEvent, merge?: Task) {
  if (composing.value || (event && isCompositionKey(event, composing.value))) return;
  event?.preventDefault();
  if (!draft.value.trim() || locked.value || smart.busy || smart.reviewing) return;
  if (event?.repeat || bugPanel.value?.reading || bugPanel.value?.choosingWindow) return;
  if (slash.open) {
    slash.choose();
    return;
  }
  refreshDay();
  if (smart.needsBoundaryReview && previewEntry.value) {
    smart.inspect(previewEntry.value);
    return;
  }
  smart.suspend();
  const lead = draftAdvance.value;
  const schedule = scheduleFor(parsed.value,lead);
  const deadline = merge && !parsed.value && !customDeadline.value ? {dueDate:null,dueTime:null} : draftDeadline.value;
  const task: NewTask = { id:operationId(), title:parsed.value?.title ?? draft.value.trim(), ...deadline,
    ...(schedule ? {schedule} : {}) };
  if (schedule?.repeat && (!deadline.dueDate || (schedule.repeat.until && deadline.dueDate > schedule.repeat.until))) {
    editWarning.value = "请先核对重复规则和截止日期";
    return;
  }
  const operation: Mutation = merge ? {type:"mergeDraft",expected:merge,item:task}
    : schedule ? {type:"createBatch",items:[task]} : {type:"create",...task};
  const learn = smart.prefs?.learn && lead !== undefined && (!smart.generated || smart.edited || chosenLead.value);
  mutate(operation, () => {
    if (learn && lead) recordLead(sceneIcon(task.title),lead);
    if (merge) notice.value = "已合并到「" + merge.title + "」";
    draft.value = "";
    customDeadline.value = null;
    if (!visible.value.some(item => item.id === task.id)) view.value = "all";
    checkSavedReminders([merge?.id ?? task.id]);
    focusInput();
  });
}

function pasteTasks(event: ClipboardEvent) {
  if (locked.value || composing.value) return;
  if (handleSlashPaste(event)) return;
  const text = getBatchPaste(event);
  if (text) {
    issue.value = "";
    batchText.value = text;
    return;
  }
  if (!available || openingLink.value || batchText.value) return;
  const pasted = takeBugPaste(event);
  if (!pasted) return;
  const { url, browser } = pasted;
  draft.value = url;
  pastedBug.value = url;
  void nextTick(() => bugPanel.value?.readPaste(url, browser));
}

function addBatch(items: NewTask[]) {
  mutate({ type: "createBatch", items }, () => {
    batchText.value = "";
    view.value = "all";
    notice.value = "已添加 " + items.length + " 项待办";
    checkSavedReminders(items.map(task => task.id));
    focusInput();
  });
}

function closeCenter(task?: Task) {
  center.value = false;
  void refreshReminders();
  void checkQuickEntry();
  if (task) scheduling.value = task;
}
function closeSchedule() {
  scheduling.value = null;
  scheduleConflict.value = "";
  void refreshReminders();
}

async function reloadSchedule() {
  if (!scheduling.value || !scheduleConflict.value || busy.value || pending.value) return;
  const id = scheduling.value.id;
  busy.value = true;
  mutationGeneration++;
  try {
    tasks.value = await desktop.tasks();
    loaded.value = true;
    issue.value = "";
    const current = tasks.value.find(task => task.id === id && !task.completed);
    if (!current) {
      closeSchedule();
      notice.value = "任务已完成或已删除";
      return;
    }
    scheduling.value = current;
    scheduleConflict.value = "";
    scheduleVersion.value++;
  } catch {
    scheduleConflict.value = "读取最新安排失败，已保留草稿。";
  } finally {
    busy.value = false;
  }
}

function saveSchedule(expected: Task, schedule: Schedule) {
  if (scheduleConflict.value) return;
  mutate({ type: "schedule", expected, schedule }, () => {
    if (scheduling.value === expected) scheduling.value = null;
    if (smart.prefs?.learn && expected.dueTime && expected.schedule?.remindBefore !== schedule.remindBefore)
      recordLead(sceneIcon(expected.title),schedule.remindBefore ?? 0);
    if (schedule.waitingUntil && !compact.value) notice.value = "跟进时间 " + schedule.waitingUntil;
  }, () => {
    // A star toggle also writes a schedule, but has no editor or unsaved draft.
    if (scheduling.value !== expected) return;
    scheduleConflict.value = loaded.value ? issue.value : "读取最新安排失败，已保留草稿。";
    if (loaded.value) issue.value = "";
  });
}

function toggleHighlight(task: Task) {
  refreshDay();
  const schedule = { ...task.schedule };
  if (schedule.focusDate === today.value) delete schedule.focusDate;
  else {
    if (highlights.value.length >= 3) {
      editWarning.value = "今日重点已满 3 项，请先取消一项";
      return;
    }
    schedule.focusDate = today.value;
  }
  saveSchedule(task, schedule);
}

function skipOccurrence(expected: Task) {
  mutate({ type: "skipOccurrence", expected }, () => {
    const next = tasks.value.find(item => item.id === expected.id);
    if (next?.dueDate) notice.value = "已跳过本次 · 下次 " + next.dueDate;
  });
}

function postpone(task: Task, { dueDate, dueTime }: Deadline) {
  if (task.dueDate === dueDate && (task.dueTime ?? null) === dueTime) return;
  const repeat = task.schedule?.repeat;
  if (repeat && (!dueDate || (repeat.until && dueDate > repeat.until))) {
    editWarning.value = "请先在「计划与提醒」中调整或停止重复，再更改截止日期。";
    return;
  }
  const previous = { dueDate: task.dueDate, dueTime: task.dueTime ?? null };
  const next = { dueDate, dueTime };

  mutate({ type: "reschedule", id: task.id, expected: previous, ...next }, () => {
    if (!compact.value && !task.completed) {
      notice.value = dueDate === nextDay(today.value) ? "已移至明天" : dueDate ? `已移至 ${dueDate}` : "已移至无日期";
      if (dueTime) notice.value += " " + dueTime;
      if (dueTime) checkSavedReminders([task.id]);
      undo.value = { type: "reschedule", id: task.id, expected: next, ...previous,
        remindBefore: !next.dueTime && previous.dueTime ? task.schedule?.remindBefore : undefined };
    }
  });
}

function remove(expected: Task) {
  mutate({ type: "delete", id: expected.id, expected }, () => {
    notice.value = "已删除";
    undo.value = { type: "undoDelete", task: expected };
  });
}

function askClearCompleted() {
  if (locked.value || hasRowEdits.value || !completed.value.length) return;
  clearPreview.value = completed.value.map(task => ({ ...task }));
  clearDialog.value?.showModal();
}

function confirmClearCompleted() {
  const expected = clearPreview.value;
  if (!expected) return;
  clearDialog.value?.close();
  clearPreview.value = null;
  mutate({ type: "clearCompleted", expected }, clearId => {
    notice.value = `已清空 ${expected.length} 项已完成事项`;
    undo.value = { type: "undoClearCompleted", clearId, tasks: expected };
    nextTick(() => undoButton.value?.focus({ preventScroll: true }));
  });
}

function dismissNotice() {
  savedReminderIds.value = [];
  notice.value = "";
  undo.value = null;
}

function undoLast() {
  const operation = undo.value;
  if (!operation) return;
  mutate(operation, () => {
    notice.value = "已撤销";
    if (operation.type === "undoClearCompleted") {
      if (compact.value) showCompactCompleted.value = true;
      else showCompleted.value = true;
    }
  });
}

async function togglePin() {
  if (locked.value) return;
  busy.value = true;
  issue.value = "";
  try { pinned.value = await desktop.setPin(!pinned.value); }
  catch (error) { issue.value = String(error); }
  finally { busy.value = false; }
}

async function backupAction(action: "export" | "pick" | "snapshots" | number, trigger?: HTMLElement) {
  if (locked.value) return;
  if (typeof action !== "number") backupTrigger = trigger ?? menuTrigger.value;
  dismissMenu();
  dismissNotice();
  busy.value = true;
  issue.value = "";
  try {
    if (action === "export") {
      if (await desktop.exportBackup()) notice.value = "已导出本机备份";
    } else if (action === "snapshots") {
      snapshots.value = await desktop.snapshots();
      showSnapshots.value = true;
    } else {
      restorePreview.value = action === "pick" ? await desktop.pickBackup() : await desktop.snapshot(action);
      if (restorePreview.value) {
        showSnapshots.value = false;
        await readRestoreCurrent();
      }
    }
  } catch (error) { issue.value = String(error); }
  finally {
    busy.value = false;
    if (!restorePreview.value && !showSnapshots.value) focusBackupTrigger();
  }
}

function focusBackupTrigger() {
  const target = backupTrigger;
  backupTrigger = undefined;
  nextTick(() => target?.focus());
}

function closeBackup() {
  restorePreview.value = null;
  restoreCurrent.value = null;
  showSnapshots.value = false;
  issue.value = "";
  focusBackupTrigger();
}

// Reads only current tasks; the existing restore mutation/receipt is unchanged.
// Invalidate any older quick-entry poll that started before the modal locked.
async function latestRestoreTasks() {
  ++mutationGeneration;
  const latest = await desktop.tasks();
  tasks.value = latest;
  void refreshReminders();
  return latest;
}

async function readRestoreCurrent() {
  restoreCurrent.value = null;
  issue.value = "";
  try { restoreCurrent.value = await latestRestoreTasks(); }
  catch { issue.value = "无法读取本机清单，请重新核对。未执行恢复。"; }
}

async function refreshRestore() {
  if (!restorePreview.value || busy.value || pending.value) return;
  busy.value = true;
  try { await readRestoreCurrent(); }
  finally { busy.value = false; }
}

async function confirmRestore() {
  const backup = restorePreview.value;
  const reviewed = restoreCurrent.value;
  if (!backup || !reviewed || busy.value || pending.value) return;
  busy.value = true;
  issue.value = "";
  try {
    const latest = await latestRestoreTasks();
    if (!sameRestoreSnapshot(reviewed, latest)) {
      restoreCurrent.value = null;
      issue.value = "本机清单已变化，请重新核对后再确认。未执行恢复。";
      return;
    }
  } catch {
    restoreCurrent.value = null;
    issue.value = "无法核对本机清单，请重新核对。未执行恢复。";
    return;
  } finally {
    busy.value = false;
  }
  // The reread detects changes already visible now; it is not atomic with the
  // native transaction. Synchronously hand off to its existing mutation lock.
  restorePreview.value = null;
  restoreCurrent.value = null;
  mutate({ type: "restore", backup }, () => {
    focusBackupTrigger();
    notice.value = "已恢复，原清单已存入本机快照";
    showCompleted.value = false;
    view.value = "all";
  });
}
</script>

<template>
  <main class="todo" :data-material="effectiveMaterial" :data-theme="appearance.theme"
    :data-surface="appearance.surface" :data-platform="windows ? 'windows' : 'mac'"
    :class="{ compact: compact && !collapsed, edge: edge && !collapsed, collapsed, panel: settingsPanel || aiPanel }"
    :style="{ opacity }" @pointerleave="idle.leave" @pointerenter="idle.enter">
    <button v-if="restoreFailed" class="idle-retry" aria-label="重试展开待办清单" @click="idle.expand">
      <UiIcon name="refresh" :size="16" /><span role="alert">重试</span>
    </button>
    <button v-if="collapsed" class="idle-tab" :inert="restoreFailed" aria-label="展开待办清单" aria-describedby="idle-count" @click="idle.expand">
      <UiIcon name="list" :size="18" />{{ allCount > 99 ? '99+' : allCount }}
      <i v-if="urgent || actionResult?.warning" aria-hidden="true"></i>
      <span class="sr-only" id="idle-count">{{ allCount }} 项未完成{{ urgent ? '，有逾期或高优先级待办' : '' }}{{ actionResult?.warning ? '，有操作需核对' : '' }}</span>
    </button>
    <SettingsPanel v-else-if="settingsPanel" ref="settingsView" :preferences="prefs" :native-material="nativeMaterial" :has-draft="hasDraft"
      :cycle-status="cycleStatus" @cycle-saved="cycleStatus=$event" @retry-cycle="connectCycle"
      :initial-tab="settingsTab" :update-status="updateStatus" :installation-blocked="installationBlocked"
      :backup-busy="locked || showSnapshots" @backup="backupAction" @update="updateStatus = $event"
      @saved="savedPreferences" @preview="previewAppearance" @drag="dragHeader" @close="closeSettings" />
    <AiPanel v-else-if="aiPanel" :tasks="tasks" :today="today" :now="now" :locked="locked" :initial-text="draft"
      @drag="dragHeader" @close="aiPanel = false" @settings="openSettings('ai')" @apply="applyAi" @date="pickAiDate" @automate="draftWebOperation" />

    <template v-else-if="compact">
      <h1 class="sr-only">{{ edge ? '单项贴条' : '专注待办' }}</h1>
      <header class="compact-header" :inert="previewId !== null" @pointerdown="dragHeader">
        <FocusControls :key="prefs.display.mode" :edge="edge" :focus="prefs.display.focus" :locked="locked"
          :warning="actionResult?.warning" @review="openAutomation(); dismissResults()"
          :cycle-title="cycleTitle" :cycle-keys="windowAriaKeys" @cycle="cycleWindow(true)"
          @switch="switchDisplay" @snap="snapWindow" @settings="openSettings()" />
      </header>
      <section :key="prefs.display.mode" class="compact-scroll inset-scroll"
        :class="{ scrolling, 'show-completed': showCompactCompleted && completed.length }"
        @scroll="onScroll"
        :inert="previewId !== null" aria-label="悬浮待办">
        <div v-if="edge" class="edge-row" @pointerdown="dragHeader">
          <template v-for="task in visibleFocusItems" :key="JSON.stringify(task)">
            <input type="checkbox" class="task-check" :aria-label="'完成：' + task.title" :disabled="locked"
              :checked="task.completed" @change="($event.target as HTMLInputElement).checked = false; setCompleted(task, true)">
            <div class="compact-title">
              <FocusTitle :title="task.title" :enabled="prefs.display.marqueeTitles" :locked="locked"
                :preview-open="previewId !== null" @preview="openTitlePreview(task, $event)" />
              <small v-if="task.dueDate || task.priority !== 'normal' || task.schedule?.waitingUntil || task.schedule?.focusDate === today" :class="{ overdue: isOverdue(task.dueDate, today, task.dueTime, now) }">
                {{ edgeTiming(task) }}<template v-if="task.schedule?.focusDate===today"> · 今日重点</template><template v-else-if="task.priority !== 'normal'"> · {{ priorityLabels[task.priority] }}优先级</template>
              </small>
            </div>
          </template>
          <span v-if="!visibleFocusItems.length" class="edge-empty">暂无符合条件的待办。<button @click="switchDisplay('full')">展开清单</button></span>
        </div>
        <ul v-else-if="visibleFocusItems.length" class="task-list">
          <TaskRow v-for="task in visibleFocusItems" :key="task.id" :task="task" :today="today" :now="now" :locked="locked"
            compact :marquee-titles="prefs.display.marqueeTitles" :preview-open="previewId !== null"
            :upcoming="prefs.display.focus==='upcoming'" :snooze="snoozes.get(task.id)" :reminders-on="remindersOn"
            @schedule="scheduling=task" @skip="skipOccurrence(task)" @highlight="toggleHighlight(task)"
            @preview="openTitlePreview(task, $event)" @reschedule="postpone(task, $event)"
            @complete="setCompleted(task, $event)"
            @priority="mutate({ type:'setPriority', id:task.id, priority:$event })" @remove="remove" />
        </ul>
        <div v-else class="empty">
          <UiIcon name="check-square" :size="34" />暂无符合条件的待办。
          <button @click="switchDisplay('full')">展开清单 <UiIcon name="chevron-right" :size="15" /></button>
        </div>
        <template v-if="!edge && overdueTasks.length">
          <button class="backlog-toggle" :aria-expanded="expandedBacklog" :disabled="locked" @click="expandedBacklog=!expandedBacklog">
            <UiIcon :name="expandedBacklog?'chevron-down':'chevron-right'" :size="15"/>已逾期 · {{ overdueTasks.length }} 项
          </button>
          <ul v-if="expandedBacklog" class="task-list" aria-label="已逾期">
            <TaskRow v-for="task in overdueTasks" :key="task.id" :task="task" :today="today" :now="now" :locked="locked"
              compact :marquee-titles="prefs.display.marqueeTitles" :preview-open="previewId !== null"
              :snooze="snoozes.get(task.id)" :reminders-on="remindersOn" @preview="openTitlePreview(task, $event)"
              @schedule="scheduling=task" @skip="skipOccurrence(task)" @highlight="toggleHighlight(task)" @reschedule="postpone(task, $event)"
              @complete="setCompleted(task, $event)"
              @priority="mutate({ type:'setPriority', id:task.id, priority:$event })" @remove="remove" />
          </ul>
        </template>
        <CompletedSection v-if="completed.length" v-model:expanded="showCompactCompleted" :count="completed.length" :locked="locked" @clear="askClearCompleted">
          <ul ref="compactFinished" class="task-list finished" aria-label="悬浮窗已完成任务">
            <li v-for="task in completed" :key="JSON.stringify(task)">
              <label>
                <input type="checkbox" class="task-check" :aria-label="'恢复：' + task.title" :disabled="locked" :checked="task.completed"
                  @change="($event.target as HTMLInputElement).checked = true; setCompleted(task, false)">
                <span>{{ task.title }}</span><UiIcon name="undo" :size="16" />
              </label>
            </li>
          </ul>
        </CompletedSection>
      </section>
      <div v-if="previewTask" class="title-preview-backdrop" @click.self="closeTitlePreview()">
        <section class="title-preview-dialog" role="dialog" aria-modal="true" aria-label="待办全文" @keydown="trapPreview">
          <header>
            <strong>待办全文</strong>
            <small>{{ shortDateLabel(previewTask.dueDate, today, false, previewTask.dueTime, now) }} · {{ priorityLabels[previewTask.priority ?? 'normal'] }}优先级</small>
          </header>
          <div ref="previewBody" tabindex="0" class="title-preview-body">{{ previewTask.title }}</div>
          <footer>
            <button @click="closeTitlePreview()">关闭</button>
            <button class="primary" :disabled="locked" @click="openFullTask">在完整清单打开</button>
          </footer>
        </section>
      </div>
    </template>

    <template v-else>
      <header class="header" @pointerdown="dragHeader">
        <div class="controls">
          <button aria-label="提醒中心" title="提醒中心与免打扰" :disabled="locked" @click="center=true">
            <UiIcon name="bell" :size="18"/>
          </button>
          <button aria-label="切换到悬浮窗" :title="cycleTitle" :disabled="locked"
            :aria-description="focusLabels[prefs.display.focus] + ' · 最多 ' + prefs.display.count + ' 项'"
            :aria-keyshortcuts="windowAriaKeys" @click="cycleWindow(true)">
            <UiIcon name="compact" :size="18" />
          </button>
          <button class="pin" :class="{ active: pinned }" :aria-pressed="pinned" :disabled="locked"
            :title="pinned ? '取消置顶' : '置顶'" @click="togglePin">
            <UiIcon name="pin" :size="18" /><span class="sr-only">{{ pinned ? '已置顶' : '置顶' }}</span>
          </button>
          <button ref="menuTrigger" aria-label="更多设置" title="更多设置" aria-haspopup="dialog"
            :aria-expanded="menu" :disabled="locked" @click="menu = !menu"><UiIcon name="ellipsis" :size="20" /></button>
        </div>
        <div class="heading">
          <h1>待办清单</h1><time :datetime="today">{{ dayHeading }}</time>
        </div>
        <div class="list-tools">
          <nav aria-label="清单视图" class="tabs segments">
            <button :class="{ selected: view === 'all' }" :aria-pressed="view === 'all'" :disabled="locked" @click="view = 'all'">全部 <span>{{ allCount }}</span></button>
            <button :class="{ selected: view === 'today' }" :aria-pressed="view === 'today'" :disabled="locked" @click="view = 'today'">今天 <span>{{ todayCount }}</span></button>
            <button :class="{ selected: view === 'waiting' }" :aria-pressed="view==='waiting'" :disabled="locked" @click="view='waiting'">跟进 <span>{{ waitingTasks.length }}</span></button>
          </nav>
          <button class="recognize" :disabled="locked" @click="openAssistant" title="识别待办和日期，或拆分已有任务">
            <UiIcon name="sparkles" :size="16" />AI 识别
          </button>
        </div>
      </header>
      <AnchoredPopover v-if="menu && menuTrigger" :anchor="menuTrigger" label="更多设置" :width="windows ? 244 : 222" @dismiss="dismissMenu">
        <div class="settings-menu">
          <button data-initial-focus :disabled="locked" @click="openSettings()"><UiIcon name="settings" />应用设置</button>
          <button :disabled="locked" aria-label="缩为悬浮窗" :aria-keyshortcuts="windowAriaKeys" aria-describedby="compact-summary" @click="dismissMenu(); switchDisplay('compact')">
            <UiIcon name="compact" />
            <span>缩为悬浮窗<small id="compact-summary">{{ focusLabels[prefs.display.focus] }} · 最多 {{ prefs.display.count }} 项</small></span>
            <kbd v-if="windowKeys">{{ windowKeys }}</kbd>
          </button>
          <button :disabled="locked" @click="dismissMenu(); switchDisplay('edge')"><UiIcon name="snap" />缩为边角贴条</button>
          <button :disabled="locked" @click="openAssistant"><UiIcon name="sparkles" />AI 助手</button>
          <button :disabled="locked" @click="openAutomation()"><UiIcon name="route" />执行中心</button>
          <button class="menu-divider" :disabled="locked" @click="openSettings('backup')"><UiIcon name="layers" />备份与恢复</button>
          <button v-if="nativeMaterial !== 'opaque'" :aria-pressed="opaqueContent" :disabled="locked" @click="toggleOpaqueContent">
            <UiIcon name="window" />{{ opaqueContent ? '使用系统材质' : '不透明内容' }}
          </button>
        </div>
      </AnchoredPopover>
      <YunxiaoLoginPrompt v-if="available && loginSignals.length && !idleBlocked && !smart.reviewing"
        ref="loginPrompt" :tasks="tasks" :signals="loginSignals" @resumed="resumedLogin" @refresh="checkPendingActions"/>
      <div v-if="!available" class="banner" role="status">浏览器只读预览。请在桌面应用中使用本机 SQLite 清单。</div>
      <div v-else-if="pendingActions > 0" class="banner" role="status">
        <span>{{ pendingActions }} 项操作待确认{{ actionResult?.warning ? " · " + actionResult.text : "" }}</span>
        <button :disabled="locked" aria-label="查看待确认操作" @click="openAutomation()">执行中心</button>
      </div>
      <div v-else-if="actionResult && !loginPrompt?.active" class="banner action-result" :class="{ warning: actionResult.warning }" role="status">
        <span>{{ actionResult.text }}</span>
        <button :disabled="locked" aria-label="查看操作结果" @click="openAutomation(); dismissResults()">{{ actionResult.warning ? "查看原因" : "查看结果" }}</button>
        <button aria-label="收起操作结果" @click="dismissResults"><UiIcon name="x" :size="14"/></button>
      </div>
      <section class="new-task" aria-label="添加待办">
        <button class="plus" :class="{ ready: draft.trim() }" :aria-label="slash.open ? '选择指令' : '添加新任务'" :title="slash.open ? '选择指令 (Enter)' : '添加待办 (Enter)'" :disabled="locked || smart.busy || bugPanel?.reading || bugPanel?.choosingWindow" @click="draft.trim() ? create() : focusInput()">
          <UiIcon :name="draft.trim() ? 'arrow-return' : 'plus'" :size="18" />
        </button>
        <input ref="input" v-model="draft" aria-label="添加待办" placeholder="添加待办，或输入 / 选择指令" maxlength="2000" :disabled="locked && !savingBug" :readonly="savingBug"
          :role="slash.open ? 'combobox' : undefined" :aria-expanded="slash.open || undefined"
          :aria-controls="slash.open ? slash.listId : undefined" :aria-activedescendant="slash.open ? slash.activeId : undefined"
          @keydown="draftKey" @paste="pasteTasks" @compositionstart="composing = true" @compositionend="composing = false" />
        <DateControl :value="draftDeadline.dueDate" :time="draftDeadline.dueTime" :today="today" :now="now"
          :disabled="locked" label="新任务日期" draft @change="smart.suspend(); chosenLead=undefined; customDeadline = $event" />
        <QuickYunxiao v-if="pastedBug && !composing && !batchText && !savingBug" ref="bugPanel" :key="pastedBug" :url="pastedBug"
          inline can-use-chrome via="chrome" :day="today" :disabled="locked || openingLink" @start="linkPastedBug"/>
        <SlashCommands v-if="slash.open && !composing" :slash="slash" :disabled="locked"/>
        <div v-else-if="linkInput && !composing && !savingBug && !bugPanel?.reading && !bugPanel?.choosingWindow" class="parsed link-preview">
          <UiIcon name="link" :size="16" />
          <template v-if="draftLink">
            <span v-if="draftType">云效{{ draftType }}</span>
            <bdi v-else class="link-domain" dir="ltr" :title="draftPage?.hostname">{{ draftPage?.hostname }}</bdi>
            <button type="button" class="suggest" :disabled="locked || openingLink || linkGuarded"
              :aria-busy="openingLink" @click="showDraftLink">{{ pastedBug ? '前往快速录入' : '在快速录入中读取' }}</button>
            <p v-if="linkFailed" class="link-error" role="alert">未能打开快速录入，链接已保留，请重试。</p>
          </template>
          <template v-else-if="correction">
            <bdi class="link-domain" dir="ltr" :title="correction">{{ correction }}</bdi>
            <button type="button" class="suggest" :disabled="locked || linkGuarded" @click="correctLink">修正网址</button>
          </template>
          <template v-else>请核对链接，使用完整的 https:// 地址。</template>
        </div>
        <div v-else-if="parsed" class="parsed" role="status">
          <UiIcon :name="entryIcon(parsed) ?? 'sparkles'" :size="15" />
          <span :title="parsed.title">{{ parsed.title }}</span>
          <time v-if="draftAlarm && !chosenLead">{{ draftAlarm }}{{ remindersOn===false ? '（已关闭）' : '' }}</time>
          <button v-if="offeredLead" class="suggest" :aria-pressed="!!chosenLead" :disabled="locked"
            :aria-label="chosenLead ? '取消建议提醒' : '提前'+offeredLead+'分钟提醒'" @click="toggleLead">
            <UiIcon :name="chosenLead ? 'check' : 'bell'" :size="14"/>
            {{ chosenLead ? draftAlarm + (remindersOn===false ? '（已关闭）' : '') : '提前'+offeredLead+'分提醒' }}
          </button>
          <button :disabled="locked" @click="keepOriginal=true; chosenLead=undefined; customDeadline=null; focusInput()">保留原文</button>
        </div>
        <SmartStrip v-if="draft.trim() && !composing && !linkInput && !slash.open" :smart="smart" :duplicate="duplicate" :today="today"
          :disabled="locked" :preview="previewEntry" @apply="editEntry" @merge="create(undefined,$event)" @focus="focusInput"/>
      </section>
      <DailyPicks v-if="smart.prefs?.dailyPlan && !draft.trim() && view!=='waiting'" :tasks="tasks"
        :disabled="locked" :today="today" :now="now" @choose="toggleHighlight"/>
      <section class="list-area inset-scroll" :class="{ scrolling }" @scroll="onScroll" aria-label="待办任务" :aria-busy="busy || loading">
        <div v-if="loading" role="status" class="loading">
          正在读取本机清单…
          <div class="skeleton" aria-hidden="true"></div><div class="skeleton" aria-hidden="true"></div>
        </div>
        <template v-else-if="loaded">
          <h2 v-if="todayFocusRows.length" class="today-focus-heading">今日重点 {{ todayFocusRows.length }}/3</h2>
          <ul class="task-list">
            <TaskRow v-for="(task, index) in visible" :key="task.id" :task="task" :today="today" :now="now" :locked="locked"
              :class="{ 'after-today-focus': todayFocusRows.length > 0 && index === todayFocusRows.length }"
              @automation="openAutomation(task.id)"
              :snooze="snoozes.get(task.id)" :reminders-on="remindersOn"
              @schedule="scheduling=task" @skip="skipOccurrence(task)" @highlight="toggleHighlight(task)"
              @editing="setRowEditing(task.id,$event)" @rename="renameTask"
              @reschedule="postpone(task, $event)" @complete="(completed, activation) => completeWithTitleEdit(task, completed, activation)"
              @priority="mutate({type:'setPriority',id:task.id,priority:$event})" @remove="remove" />
          </ul>
          <div v-if="!visible.length && !draft.trim()" class="empty">
            <UiIcon :name="view==='waiting' ? 'follow' : 'orbit'" :size="36" />{{ view === 'today' ? '今天没有未完成的待办。' : view==='waiting' ? '在任务菜单的「计划与提醒」中设置跟进时间。' : '还没有未完成的待办。' }}
            <small v-if="view==='all' && !completed.length">试试输入「明天下午三点开会」或粘贴多行清单</small>
          </div>
          <CompletedSection v-if="completed.length" v-model:expanded="showCompleted" :count="completed.length" :locked="locked" @clear="askClearCompleted">
            <ul class="task-list" aria-label="已完成任务">
              <TaskRow v-for="task in completed" :key="task.id" :task="task" :today="today" :now="now" :locked="locked"
                @editing="setRowEditing(task.id,$event)" @rename="renameTask"
                @reschedule="postpone(task, $event)" @complete="(completed, activation) => completeWithTitleEdit(task, completed, activation)"
                @priority="mutate({type:'setPriority',id:task.id,priority:$event})" @remove="remove" />
            </ul>
          </CompletedSection>
        </template>
      </section>
      <footer class="footer" :class="{ 'sr-only': loaded && !busy && !pending }" role="status">
        {{ busy ? '正在处理…' : pending ? '等待重试' : loaded ? '本机保存 · 无需联网' : '桌面待办清单' }}
      </footer>
    </template>

    <AutomationCenter v-if="automationTask !== null" ref="automationCenter" :key="automationTask"
      :task-id="automationTask" :tasks="tasks" :initial-prompt="automationPrompt" :initial-command="automationCommand" :initial-connections="initialConnections" @close="automationTask=null" @resumed-login="markResumed" @history-deleted="clearHistoryResults" @create-todo="createWebTodo"/>
    <ReminderCenter v-if="center" :tasks="tasks" :today="today" :now="now" :snoozes="snoozes"
      @close="closeCenter()" @open-task="closeCenter"/>
    <ScheduleDialog v-if="scheduling" :key="scheduleVersion" :task="scheduling" :today="today" :now="now"
      :busy="busy" :pending="!!pending" :conflict="scheduleConflict"
      @save="saveSchedule(scheduling,$event)" @close="closeSchedule" @reload="reloadSchedule" />
    <BatchPreview v-if="batchText" :text="batchText" :pending="!!pending" :busy="busy" :error="issue"
      @confirm="addBatch" @cancel="batchText=''; issue=''; focusInput()" />
    <dialog ref="renameDialog" class="clear-dialog" aria-labelledby="rename-heading" @cancel.prevent="resolveRename(false)">
      <template v-if="renameConflict">
        <h2 id="rename-heading">{{ renameConflict.current ? '其他窗口已更新这项待办' : '暂时无法保存标题' }}</h2>
        <p v-if="renameConflict.current">当前标题<strong>{{ renameConflict.current.title }}</strong></p>
        <p v-else>{{ loaded ? "这项待办已不存在。" : "读取最新待办失败。" }}可以先复制草稿。</p>
        <p>我的草稿<strong>{{ renameConflict.draft }}</strong></p>
        <div>
          <button type="button" autofocus @click="resolveRename(false)">{{ renameConflict.current ? '保留当前标题' : '关闭' }}</button>
          <button v-if="renameConflict.current" type="button" @click="resolveRename(true)">使用我的草稿</button>
        </div>
      </template>
    </dialog>
    <dialog ref="clearDialog" class="clear-dialog" aria-labelledby="clear-heading" aria-describedby="clear-description"
      @cancel="clearPreview = null" @close="clearPreview = null">
      <h2 id="clear-heading">清空 {{ clearPreview?.length }} 项已完成事项？</h2>
      <p id="clear-description">将删除整个清单中的已完成事项，未完成的待办会保留。</p>
      <div>
        <button type="button" autofocus @click="clearDialog?.close()">取消</button>
        <button type="button" class="confirm-clear" @click="confirmClearCompleted">确认清空</button>
      </div>
    </dialog>
    <BackupDialog v-if="restorePreview || showSnapshots" :preview="restorePreview" :current="restoreCurrent" :snapshots="snapshots"
      :busy="busy" :issue="issue"
      @read="backupAction" @close="closeBackup" @refresh="refreshRestore" @restore="confirmRestore" />
    <template v-else-if="!collapsed && !aiPanel && !previewTask">
      <div v-if="!settingsPanel && updateStatus?.offer && ['available','downloading','ready'].includes(updateStatus.phase)" class="banner update" role="status">
        <span>{{ updateStatus.phase === 'ready' ? '更新已验证' : updateStatus.phase === 'downloading' ? '下载更新中' : '发现新版本' }} {{ updateStatus.offer.version }}</span>
        <button :disabled="locked" @click="openUpdateSettings">查看更新</button>
      </div>
      <div v-if="issue" class="banner error" role="alert">
        <UiIcon name="circle-alert" /><span>保存或读取失败：{{ issue }}</span>
        <button v-if="pending" :disabled="busy" @click="retry">重试保存</button>
        <button v-else-if="!loaded" :disabled="loading" @click="load">重新读取</button>
        <button v-else @click="issue = ''">关闭</button>
      </div>
      <div v-else-if="editWarning && !settingsPanel" class="banner warning" role="status">
        <UiIcon name="alert" /><span>{{ editWarning }}</span>
        <button aria-label="关闭提示" @click="editWarning = ''"><UiIcon name="x" :size="16" /></button>
      </div>
      <div v-else-if="noticeText && !(reminderOffNotice && (settingsPanel || scheduling))" class="banner notice" role="status">
        <UiIcon name="check" /><span>{{ noticeText }}</span>
        <button v-if="reminderOffNotice" :disabled="locked" @click="enableReminders">开启全部提醒</button>
        <button v-if="undo" ref="undoButton" :disabled="locked" @click="undoLast">撤销</button>
        <button aria-label="关闭提示" @click="dismissNotice"><UiIcon name="x" :size="16" /></button>
      </div>
    </template>
  </main>
</template>

<style src="./theme.css"></style>
<style>
.todo {
  display: flex; flex-direction: column; gap: 9px; height: 100vh; min-height: 0; min-width: 0;
  --inset: clamp(16px, 4vw, 24px);
  --top-inset: 10px;
  padding: var(--top-inset) var(--inset) 8px;
  background: var(--base); color: var(--text); overflow: auto;
}
.todo[data-material="liquidGlass"] { background: var(--glass); }
.todo[data-material="vibrancy"] { background: var(--vibrant); }
.todo[data-material="mica"] { background: var(--mica); }
.todo[data-surface="dense"]:not([data-material="opaque"]) { background: color-mix(in srgb, var(--base) 96%, transparent); }
.todo.panel { gap: 8px; padding: 12px 16px 14px; }
.todo.collapsed { padding: 0; overflow: hidden; }
.todo .idle-tab { display: grid; place-items: center; align-content: center; gap: 3px; position: relative; width: 100%; height: 100%; padding: 0; font-size: 16px; font-weight: 650; background: var(--selection-bg); color: var(--selection-fg); outline-offset: -3px; }
.todo .idle-retry {
  position: fixed; inset: 0; z-index: 10; display: grid; place-items: center; align-content: center; gap: 4px;
  color: var(--danger); background: var(--error-surface); outline-offset: -3px; font-size: 12px;
}
.idle-tab i { position: absolute; top: 6px; right: 6px; width: 7px; height: 7px; border-radius: 50%; background: var(--warning); }
@media (prefers-contrast: more), (forced-colors: active) { .todo { opacity: 1 !important; } }
.todo.panel[data-platform="mac"] { padding-top: 5px; }
.todo.panel[data-platform="mac"] .panel-heading {
  margin-top: -5px; padding: 5px 0 0 64px; min-height: 35px;
}
.header, .compact-header, .panel-heading, .edge-row {
  -webkit-user-select: none; user-select: none; cursor: default;
}
.todo dialog > header, .todo dialog > form > header, .todo dialog > div > header,
.todo dialog :is(h2, h3, strong)[id] {
  -webkit-user-select: none; user-select: none; cursor: grab;
}
/* Include the blank area above the controls in the draggable header. */
.todo[data-platform="mac"] .header {
  margin-top: calc(-1 * var(--top-inset)); padding-top: var(--top-inset);
}
.todo[data-platform="mac"]:not(.compact) { --title-inset: 32px; }
.todo[data-platform="mac"]:not(.compact) .banner.update { order: 0; }
.header { flex: none; display: grid; gap: 9px; }
.controls { display: flex; align-items: center; gap: 4px; justify-self: end; margin-right: calc(11px - var(--inset)); }
/* Align the 30px controls with the native title bar, including short windows. */
.todo[data-platform="mac"] .header .controls { position: relative; top: calc(1px - var(--top-inset)); }
.controls button {
  display: grid; place-items: center; width: 30px; height: 30px; color: var(--muted); padding: 0;
}
.controls .active, .controls button[aria-expanded="true"] { color: var(--brand-ink); background: var(--brand-soft); }
.header .heading { display: flex; align-items: center; gap: 7px; margin-top: -9px; }
.header h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -.015em; line-height: 1.28; }
.header time { margin-left: auto; color: var(--muted); font-size: 13px; font-weight: 450; font-variant-numeric: tabular-nums; }
.settings-menu { display: flex; flex-direction: column; }
.settings-menu button {
  display: flex; align-items: center; gap: 12px; padding: 7px 10px; text-align: left;
  min-height: 33px; position: relative; font-size: 13px; font-weight: 450;
}
@media (max-height: 390px) {
  .settings-menu button { min-height: 28px; padding-block: 4px; }
}
.settings-menu button svg { color: var(--muted); }
.settings-menu kbd { margin-left: auto; font: 12px system-ui; color: var(--muted); }
.settings-menu small { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; }
.settings-menu .menu-divider { margin-top: 9px; }
.settings-menu .menu-divider::before {
  content: ""; position: absolute; top: -5px; left: 4px; right: 4px; height: 1px; background: var(--line);
}
.list-tools { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.recognize {
  display: flex; align-items: center; gap: 4px; flex: none; padding: 4px; min-height: 28px;
  color: var(--brand-ink); font-size: 13px; font-weight: 600;
}
.tabs { flex: 1; min-width: 0; gap: 1px; }
.tabs button { min-height: 25px; gap: 2px 4px; padding: 3px 1px; flex-wrap: wrap; }
.tabs span { font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; }
.parsed { grid-column: 1/-1; display: flex; flex-wrap: wrap; gap: 4px; align-items: center; padding-left: 5px; color: var(--brand-ink); font-size: 12px; }
.parsed span { flex: 1 1 6em; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.parsed time { flex: none; font-variant-numeric: tabular-nums; }
.parsed button:last-child { margin-left: auto; }
.parsed button, .backlog-toggle { flex: none; min-height: 26px; padding: 3px 6px; color: var(--muted); font-weight: 500; }
.parsed .suggest { display: inline-flex; align-items: center; gap: 3px; color: var(--brand-ink); background: var(--brand-soft); }
.parsed .suggest[aria-pressed=true] { box-shadow: inset 0 0 0 1px var(--brand); }
.link-preview {
  display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 5px;
  padding: 4px 2px 1px 5px; border-top: 1px solid var(--line); color: var(--muted);
}
.link-preview .link-domain {
  overflow-wrap: anywhere; font-weight: 500; line-height: 1.4; color: var(--text);
  max-height: 4.2em; overflow-y: auto; user-select: text;
}
.link-preview .suggest { background: var(--subtle); }
.link-preview .suggest:enabled:hover { background: var(--selection-bg); }
.link-preview .suggest:focus-visible { outline-offset: 0; }
.link-preview .link-error { grid-column: 1/-1; margin: 0; color: var(--danger); }
.backlog-toggle { font-size: 13px; display: flex; align-items: center; gap: 4px; }
.new-task {
  display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 4px;
  max-height: 40vh; overflow-y: auto; min-height: 38px; padding: 3px 4px; align-items: center; flex: none;
  border-radius: var(--radius-group); background: var(--field); border: 1px solid var(--outline);
}
.plus { color: var(--brand-ink); display: grid; place-items: center; padding: 0; height: 28px; border-radius: 50%; }
.plus.ready { background: var(--accent-fill); color: var(--accent-text); }
.plus .ui-icon { stroke-width: 2.25; }
.new-task > input { height: 30px; width: 100%; padding: 4px 1px; font-size: 14px; caret-color: var(--focus); }
.new-task > button:focus-visible { outline-offset: 0; }
.new-task:has(.slash-commands) { max-height: min(66vh, 340px); }
.new-task .slash-commands { max-height: min(calc(66vh - 46px), 292px); }
.new-task:has(.bug) { max-height: min(58vh, 278px); }
@supports selector(:has(*)) {
  .new-task:has(input:focus-visible) { border-color: var(--brand); box-shadow: 0 0 0 2px color-mix(in srgb, var(--focus) 32%, transparent); }
  .new-task input:focus-visible { outline: none; }
}
.list-area, .compact-scroll {
  flex: 1; min-height: 54px;
  padding: 0 3px 4px; scroll-padding-block: 6px;
}
.today-focus-heading {
  margin: 7px 2px 4px; color: var(--brand-ink); font-size: 13px; font-weight: 600; line-height: 1.5;
}
.task-list { padding: 0; margin: 0; list-style: none; }
.task-list > .after-today-focus { margin-block-start: 8px; border-top: 1px solid var(--line); }
.clear-dialog {
  width: min(300px, 92vw); padding: 16px; border-radius: var(--radius-panel);
  background: var(--surface); color: var(--text); border: 1px solid var(--outline); box-shadow: var(--shadow);
}
.clear-dialog h2 { margin: 0; font-size: 16px; font-weight: 600; }
.clear-dialog p { color: var(--muted); font-size: 13px; line-height: 1.45; margin: 7px 0 15px; }
.clear-dialog strong { display: block; margin-top: 3px; color: var(--text); font-weight: 500; user-select: text; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 22vh; overflow: auto; }
.clear-dialog div { display: flex; gap: 10px; }
.clear-dialog button { flex: 1; min-height: 34px; background: var(--subtle); font-size: 14px; font-weight: 500; }
.clear-dialog .confirm-clear { background: var(--error-surface); color: var(--danger); }
.clear-dialog button:hover:enabled { box-shadow: inset 0 0 0 1px currentColor; }
@media (max-height: 189px) {
  .clear-dialog { padding: 10px 14px; }
  .clear-dialog p { margin: 4px 0 8px; }
}
.empty { display: grid; justify-items: center; gap: 10px; padding: 30px 0; font-size: 14px; font-weight: 550; }
.empty > svg { color: var(--brand); }
.empty small { text-align: center; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 1.5; }
.loading { padding: 12px 3px; font-size: 13px; color: var(--muted); }
.skeleton { display: flex; gap: 12px; align-items: center; height: 42px; }
.skeleton::before, .skeleton::after { content: ""; background: var(--subtle); border-radius: 20px; }
.skeleton::before { width: 19px; height: 19px; }
.skeleton::after { height: 12px; width: 58%; }
.skeleton:last-child::after { width: 43%; }
.footer { flex: none; font-size: 12px; text-align: center; color: var(--muted); }
.banner {
  display: flex; align-items: center; gap: 8px; flex: none; min-height: 34px; max-height: 24vh;
  padding: 6px 9px; border: 1px solid var(--outline); border-radius: var(--radius-group);
  background: var(--surface); color: var(--text); font-size: 13px; overflow-wrap: anywhere;
  box-shadow: var(--control-shadow);
}
.banner span { flex: 1; min-width: 0; max-height: inherit; overflow-y: auto; }
.banner.error { color: var(--danger); background: var(--error-surface); }
.banner.warning { color: var(--warning); background: var(--warning-surface); }
.banner button { display: inline-flex; align-items: center; padding: 4px 6px; color: var(--accent); font-weight: 600; }
.notice > svg { border-radius: 50%; background: var(--accent-fill); color: var(--accent-text); padding: 2px; stroke-width: 2.7; }
.notice button:last-child { color: var(--muted); }
.banner.update { order: -1; }
.action-result button { flex: none; }
.action-result button:last-child { color: var(--muted); }
.action-result span { max-height: 2.9em; line-height: 1.45; }
.panel .notice, .panel .error { order: 1; }
.todo[data-platform="windows"] .header { grid-template-columns: 1fr auto; align-items: center; gap: 10px 4px; }
.todo[data-platform="windows"] .heading { grid-area: 1 / 1; margin-block: 0; }
.todo[data-platform="windows"] .heading time { display: none; }
.todo[data-platform="windows"] .controls { grid-area: 1 / 2; }
.todo[data-platform="windows"] .list-tools { grid-column: 1 / -1; }
.todo.compact { position: relative; padding: 1px 17px 7px; gap: 4px; }
.todo.compact[data-platform="mac"] { border-radius: var(--radius-panel); box-shadow: inset 0 0 0 1px var(--outline); }
.compact-header {
  display: flex; flex: none; align-items: center; justify-content: space-between; gap: 6px;
  border-bottom: 1px solid var(--line); padding-bottom: 4px;
}
.compact-header .controls { margin-right: -6px; }
.controls button:focus-visible, .compact-header button:focus-visible { outline-offset: -2px; }
.compact-scroll { padding-block: 0; border-top: 0; }
@media (forced-colors: active), (prefers-contrast: more) {
  .list-area, .compact:not(.edge) .compact-scroll {
    padding-inline-end: calc(3px + var(--scroll-gutter));
    margin-inline-end: calc(-1 * var(--scroll-gutter));
  }
  .list-area { border-top: 1px solid var(--control-border); }
}
.compact .empty { padding-block: 10px; gap: 5px; font-size: 13px; }
.empty button, .edge-empty button { font-size: 13px; font-weight: 600; padding: 6px; color: var(--accent); }
.finished label { display: flex; align-items: center; gap: 11px; padding: 10px 3px; border-top: 1px solid var(--line); cursor: pointer; }
.finished span { flex: 1; min-width: 0; color: var(--muted); font-size: 13px; text-decoration: line-through; overflow-wrap: anywhere; }
.todo.edge { padding-inline: 0; }
.edge .compact-header { margin-inline: 17px; }
.todo.edge .compact-scroll { margin-inline-end: 0; padding: 0; }
@media (forced-colors: none) and (prefers-contrast: no-preference) {
  .todo.edge .edge-row { padding-inline-end: 0; }
  .todo.edge .finished { margin-inline-end: 3px; }
}
.edge-row { display: flex; gap: 10px; align-items: center; padding: 7px 12px 7px 19px; min-height: 62px; border-bottom: 1px solid var(--line); }
.edge-row .compact-title { min-width: 0; flex: 1; line-height: 1.45; font-size: 15px; font-weight: 550; }
.edge-row small { display: block; font-size: 12px; color: var(--muted); margin-top: 2px; font-weight: 450; }
.edge-row .overdue { color: var(--danger); }
.edge .edge-row:only-child { border: 0; min-height: 100%; }
.edge-row .task-check { width: 23px; height: 23px; }
.edge .finished, .edge .banner { margin-inline: 15px; }
.edge-empty { flex: 1; font-size: 13px; }
.title-preview-backdrop { position: fixed; inset: 0; background: var(--scrim); display: flex; padding: 7px; z-index: 10; }
.title-preview-dialog {
  display: flex; flex-direction: column; gap: 10px; width: 100%; min-height: 0; background: var(--surface);
  border: 1px solid var(--outline); border-radius: var(--radius-panel); padding: 12px; box-shadow: var(--shadow);
}
.title-preview-dialog header, .title-preview-dialog footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.title-preview-dialog small { color: var(--muted); font-size: 11px; }
.title-preview-body {
  flex: 1; min-height: 0; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px;
  line-height: 1.55; padding: 6px 8px; background: var(--field); border: 1px solid var(--outline); border-radius: var(--radius-group);
}
.title-preview-dialog button { padding: 7px 10px; flex: 1; font-size: 13px; }
.title-preview-dialog button:not(.primary) { background: var(--subtle); flex: .65; }
@media (max-height: 380px) {
  .todo:not(.panel, .compact, .collapsed) { --top-inset: 6px; padding-bottom: 6px; }
  .header { gap: 8px; }
}
@media (max-height: 189px) {
  .title-preview-dialog { gap: 6px; padding: 7px 10px; }
  .title-preview-dialog button { padding-block: 5px; }
  .edge .show-completed .edge-row { min-height: 54px; padding-block: 5px; }
  /* Keep the toolbar, current task, completed toggle and undo visible at 320 × 148. */
  .todo.edge:has(.banner) { gap: 2px; padding-bottom: 3px; }
  .edge:has(.banner) .compact-header { padding-bottom: 1px; }
  .edge:has(.banner) .edge-row { min-height: 47px; padding-block: 2px; }
  .edge .banner { min-height: 32px; padding-block: 2px; }
  .edge .banner.update { order: 0; }
  .edge .banner.update:has(~ .banner) { display: none; }
}
@media (prefers-contrast: more), (prefers-reduced-transparency: reduce) {
  .todo[data-material], .todo[data-material][data-surface="dense"] { background: var(--base); }
}
@media (forced-colors: active) {
  .todo[data-material], .todo[data-material][data-surface="dense"] { background: Canvas; color: CanvasText; }
}
</style>
