<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./desktop";
import { isDialogDragTarget } from "./dialogDrag";
import { shortcutApi, type QuickEditRequest, type QuickEntryRequest } from "./shortcut";
import SmartStrip from "./SmartStrip.vue";
import {useEntry, duplicateOf, scheduleFor} from "./useEntry";
import {recordLead} from "./habits";
import type {Entry} from "./entryRules";
import { getBatchPaste } from "./quickDeadline";
import { alarmLabel, sceneIcon, taskIcon } from "./intent";
import BatchPreview from "./BatchPreview.vue";
import { isCompositionKey, localDay, localTime, operationId, shortDateLabel, validCalendarDate, validDeadline, type Deadline, type NewTask, type Task } from "./tasks";
import { hasTimedDeadline } from "./reminderStatus";
import QuickTimes from "./QuickTimes.vue";
import QuickLink from "./QuickLink.vue";
import SlashCommands from "./SlashCommands.vue";
import { handleSlashPaste, isSlashInput, useSlashCommands } from "./slashCommands";
import { looksLikeLink, suggestedLink, webLink } from "./taskLink";
import QuickYunxiao from "./QuickYunxiao.vue";
import { isBugUrl, takeBugPaste, startBug, yunxiaoType, type BugStart, type BugVia } from "./yunxiao";
import { useActivationGuard } from "./useActivationGuard";
import UiIcon from "./UiIcon.vue";

const { scrolling, onScroll } = useScrollActivity();
const input=ref<HTMLInputElement|null>(null),submitButton=ref<HTMLButtonElement|null>(null);
const draft=ref(""),busy=ref(false),composing=ref(false),issue=ref(""),notice=ref("");
type EntryReceipt = { kind:"create"; request:QuickEntryRequest; keepDraft: boolean }
  | { kind:"edit"; request:QuickEditRequest } | { kind:"bug"; request:BugStart; source?:string };
const pending=shallowRef<EntryReceipt|null>(null);
const { locked:retryLocked, guard:guardRetry } = useActivationGuard();
const bugPanel = ref<InstanceType<typeof QuickYunxiao>>();
const bugUrl = computed(() => isBugUrl(draft.value.trim()) ? draft.value.trim() : "");
const linkPanel = ref<InstanceType<typeof QuickLink>>();
const linkUrl = computed(() => webLink(draft.value.trim()));
const canUseChrome = navigator.platform.startsWith("Mac");
const defaultVia = canUseChrome ? "chrome" : "api";
const bugVia = ref<BugVia>(defaultVia);
watch(bugUrl, () => { bugVia.value = defaultVia; });
const conflict=ref(false);
const matches=ref<Task[]>([]), selected=ref(0), searching=ref(false), searchIssue=ref("");
const edit=ref<{expected:Task;title:string;dueDate:string;dueTime:string;completed:boolean;query:string}|null>(null);
const editInput=ref<HTMLInputElement|null>(null);
const editDateInput=ref<HTMLInputElement|null>(null);
const editTimeInput=ref<HTMLInputElement|null>(null);
const dateError="截止日期无效，请选择 0001-01-01 至 9999-12-31。";
const timeError="截止时间无效，请选择 00:00 至 23:59，或清空时间。";
const titleError="待办不能为空或超过 2000 个字符";
const editFields = {
  invalidDate: { message: dateError, input: editDateInput },
  invalidTime: { message: timeError, input: editTimeInput },
  invalidTitle: { message: titleError, input: editInput },
};
const showingResults=computed(()=>!edit.value&&!pending.value&&!composing.value&&matches.value.length>0);
const selectedTask=computed(()=>showingResults.value?matches.value[selected.value]:undefined);
const batchText = ref("");
const slash = useSlashCommands(draft, command => {
  if (busy.value || retryLocked.value || composing.value || edit.value || pending.value || batchText.value) return;
  void close(command);
});
const showCommands = computed(() => slash.open && !composing.value && !edit.value && !pending.value && !batchText.value);
const clock = shallowRef(new Date());
const today = computed(() => localDay(clock.value));
const now = computed(() => localTime(clock.value));
const creating = computed(() => !edit.value && !pending.value && !!draft.value.trim());
const showBug = computed(() => !!bugUrl.value && creating.value && !composing.value && !batchText.value);
const showLink = computed(() => !!linkUrl.value && creating.value && !composing.value && !batchText.value);
const linkHint = computed(() => creating.value && !composing.value && !batchText.value &&
  !showBug.value && !showLink.value && looksLikeLink(draft.value));
const correction = computed(() => linkHint.value ? suggestedLink(draft.value) : undefined);
function applyCorrection() {
  if (!correction.value || busy.value || pending.value) return;
  draft.value = correction.value;
  guardRetry();
  focusInput();
}
const keepOriginal = ref(false);
const smart = useEntry(draft,composing,keepOriginal,()=>clock.value,
  ()=>creating.value && !looksLikeLink(draft.value) && !/^[/／]/.test(draft.value.trimStart()) &&
    !manual.value && !chosenLead.value && !busy.value && !batchText.value);
const detected = computed(()=>slash.open || bugUrl.value || linkUrl.value || linkHint.value ? null : smart.entry);
const newTitle = computed(() => detected.value?.title ?? draft.value.trim());
const searchTitle = computed(() => smart.needsBoundaryReview ? draft.value.trim() : newTitle.value);
const manual = ref<{dueDate:string;dueTime:string} | null>(null);
const deadlineFields = computed(() => edit.value ?? manual.value);
const newDeadline = computed(() => {
  if (manual.value) return manual.value;
  return {
    dueDate: detected.value ? detected.value.dueDate ?? "" : today.value,
    dueTime: detected.value?.dueTime ?? "",
  };
});
const chosenLead = ref<number>();
const offeredLead = computed(() => {
  const entry = detected.value;
  if (manual.value || !entry?.dueTime || entry.schedule?.remindBefore || smart.edited) return;
  return chosenLead.value ?? smart.suggest(entry,today.value,now.value);
});
const remindBefore = computed(() => {
  if (!newDeadline.value.dueTime) return;
  return detected.value?.schedule?.remindBefore ?? chosenLead.value;
});
const alarm = computed(() => {
  const { dueDate, dueTime } = newDeadline.value;
  if (!remindBefore.value || !dueTime || !validDeadline(dueDate, dueTime)) return "";
  return alarmLabel(dueDate, dueTime, remindBefore.value, today.value, now.value);
});
const previewEntry = computed<Entry|null>(()=>detected.value && ({
  ...detected.value,dueDate:newDeadline.value.dueDate || null, dueTime:newDeadline.value.dueTime || null,
  schedule:scheduleFor(detected.value,remindBefore.value),
}));
const duplicate = computed(()=> !smart.needsBoundaryReview && (detected.value || manual.value)
  ? duplicateOf(matches.value, newTitle.value) : undefined);
function editEntry(value: Entry) {
  manual.value = null;
  chosenLead.value = undefined;
  smart.edit(value);
  focusInput();
}
function toggleLead() {
  smart.suspend();
  chosenLead.value = chosenLead.value ? undefined : offeredLead.value;
  selected.value = matches.value.length;
  focusInput();
}
function setDeadline() {
  smart.suspend();
  chosenLead.value = undefined;
  selected.value = matches.value.length;
  manual.value = { ...newDeadline.value };
  void nextTick(() => editTimeInput.value?.focus());
}
function cancelDetection() {
  chosenLead.value = undefined;
  keepOriginal.value = true;
  manual.value = null;
  issue.value = "";
  focusInput();
}
watch(creating, (visible, _, onCleanup) => {
  if (!visible) return;
  function refreshClock() {
    const date = new Date();
    if (localDay(date) !== today.value || localTime(date) !== now.value) clock.value = date;
  }
  refreshClock();
  const timer = window.setInterval(refreshClock, 1000);
  onCleanup(() => window.clearInterval(timer));
});
const narrow = window.matchMedia("(max-width: 480px)");
const stacked = ref(narrow.matches);
const heldLink = "已保留当前输入。请先处理草稿，再从主窗口带入链接。";
type QuickAppearance = {
  material: "opaque" | "liquidGlass" | "vibrancy" | "mica";
  theme: "system" | "light" | "dark";
  surface: "system" | "dense" | "opaque";
  remindersEnabled?: boolean;
};
const fallbackAppearance: QuickAppearance = { material: "opaque", theme: "system", surface: "opaque" };
const appearance=ref<QuickAppearance>(fallbackAppearance);
const reminderOff = computed(() => {
  if (appearance.value.remindersEnabled !== false || pending.value || composing.value || batchText.value) return false;
  if (edit.value) return !edit.value.completed && hasTimedDeadline(edit.value);
  // An existing advance-reminder label already includes the disabled state.
  return creating.value && !alarm.value && hasTimedDeadline(newDeadline.value);
});
const expandedHeight = computed(() => {
  if (batchText.value || smart.reviewing || notice.value === heldLink) return 366;
  if (slash.open) return Math.min(366, 114 + 34 * slash.items.length + (issue.value || notice.value ? 72 : 0));
  if (pending.value?.kind === "bug" && issue.value) return 186;
  if (!creating.value && notice.value && !edit.value) return 166;
  if (showLink.value) {
    const panel = linkPanel.value;
    if (panel?.error || issue.value || panel?.phase === "chrome") return 366;
    if (panel?.phase === "ai" || panel?.hasPreview) return stacked.value ? 336 : 312;
    return stacked.value ? 278 : 248;
  }
  if (showBug.value) {
    if (canUseChrome) {
      if (bugPanel.value?.choosingWindow) return 366;
      if (bugPanel.value?.hasPreview) return stacked.value ? 366 : 340;
      if (bugPanel.value?.access) return stacked.value ? 366 : 332;
      return issue.value || bugPanel.value?.error ? 332 : 264;
    }
    if (bugPanel.value?.hasPreview) return stacked.value ? 340 : 310;
    return issue.value || bugPanel.value?.error ? 266 : 184;
  }
  if (edit.value) {
    const editorHeight = stacked.value ? 224 : 238;
    return issue.value ? editorHeight + 90 : editorHeight + (reminderOff.value ? 40 : 0);
  }
  if (!creating.value) return null;
  // Plain input stays in the native bar. Only previews, fields and results add height.
  const results = showingResults.value ? 51 * (matches.value.length + 1) : 0;
  const timing = manual.value ? 89 : detected.value ? 42 : 0;
  const reminder = (remindBefore.value || offeredLead.value) && (stacked.value || manual.value) ? 32 : 0;
  const message = issue.value || searchIssue.value ? 72 : (notice.value || reminderOff.value) ? 40 : 0;
  const recognition = smart.canRequest || smart.warning || duplicate.value || smart.edited || detected.value?.schedule?.checklist ||
    detected.value?.schedule?.repeat || detected.value?.schedule?.waitingUntil;
  const extra = (linkHint.value ? 62 : 0) + timing + results + reminder + message + (recognition ? (duplicate.value ? 86 : 46) : 0)
    + (smart.warning || previewEntry.value?.note ? 43 : 0)
    + (smart.needsBoundaryReview ? 95 : 0);
  return extra ? (stacked.value ? 76 : 88) + extra : null;
});
function updateWidth() { stacked.value = narrow.matches; }
let querySequence=0;
let matchedQuery="";
// A quick Enter may precede even the debounced search. Only that query
// may create a task, and only after confirming that it has no matches.
let enterForQuery: number | undefined;
function cancelEarlyEnter() {
  enterForQuery = undefined;
}
// macOS delivers an inactive window's first mouse click to this WebView.
// Keep that gesture off saves, authorization, and AI even after a long press.
const { locked: refocusing, guard: guardFocus } = useActivationGuard();
const focusNotice = "请先聚焦快速录入窗口，核对后再操作。";
let returning = false;
let activationPress = false;
function lostFocus() {
  returning = true;
  cancelEarlyEnter();
}
function gainedFocus() {
  if (canUseChrome && returning) guardFocus();
  returning = false;
  focusEntry();
}
function activationOnly() {
  return canUseChrome && (refocusing.value || !document.hasFocus() || document.hidden);
}
// Wait until click bubbles so clearing the notice cannot move a pressed button.
function clearFocusNotice() {
  if (notice.value === focusNotice) notice.value = "";
}
function protectActions(event: Event) {
  if (!canUseChrome) return;
  const click = event instanceof MouseEvent;
  const button = event.target instanceof Element ? event.target.closest("button") : null;
  // The channel switch is local. The preview component independently verifies
  // a visible, trusted primary click and never grants write permission here.
  if (click && (!button || button.matches("[data-chrome-preview], .bug .segments button"))) return;
  const checking = click && button?.hasAttribute("data-chrome-check");
  if (checking) {
    // A read-only window check can start on the first click back from Settings.
    const keyboard = event.detail === 0 && document.hasFocus();
    if (event.isTrusted && event.button === 0 && (event.detail === 1 || keyboard)
        && document.visibilityState === "visible" && !document.hidden) return;
  } else if (!activationOnly() && !(click && event.detail > 0 && activationPress)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!checking) notice.value = focusNotice;
}
function onQuickPointerDown(event: PointerEvent) {
  activationPress = activationOnly();
  cancelEarlyEnter();
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  if (!event.target.closest(".window-grip, .entry-icon") && !isDialogDragTarget(event.target, event.clientY)) return;
  event.preventDefault();
  void desktop.dragWindow().catch(() => { if (!issue.value) issue.value = "无法移动快速录入窗口"; });
}
let resizeChain=Promise.resolve();
function resize(height: number | null) {
  resizeChain = resizeChain.then(() => shortcutApi.expand(height)).catch(() => {
    // The current window remains scrollable if native resizing fails.
  });
}
watch(expandedHeight,resize);
function resetSearch(){
  querySequence++;matches.value=[];selected.value=0;searching.value=false;searchIssue.value="";
}
async function search(){
  resetSearch();
  const query=searchTitle.value, sequence=querySequence;
  if(!query||slash.open||bugUrl.value||linkUrl.value||batchText.value||busy.value||edit.value||pending.value||composing.value||Array.from(query).length>2000)return;
  searching.value=true;
  try{
    await new Promise(resolve=>setTimeout(resolve,100));
    if(closed||sequence!==querySequence)return;
    const result=await shortcutApi.search(query);
    if (!closed && sequence === querySequence) {
      matchedQuery = query;
      matches.value = result;
      selected.value = manual.value || chosenLead.value || detected.value ? result.length : 0;
      if (!result.length && enterForQuery === sequence) void add();
    }
  }catch{
    if(!closed&&sequence===querySequence)searchIssue.value="搜索暂不可用，仍可明确选择新建。";
  }finally{
    if(!closed&&sequence===querySequence)searching.value=false;
  }
}
watch(draft, (value, previous) => {
  chosenLead.value = undefined;
  keepOriginal.value = false;
  notice.value = "";
  if (!pending.value && (isSlashInput(previous) || isBugUrl(previous.trim()) || webLink(previous.trim()))) issue.value = "";
  if (slash.open || bugUrl.value || linkUrl.value) manual.value = null;
  if (!value.trim()) {
    manual.value = null;
    if (issue.value === dateError || issue.value === timeError) issue.value = "";
  }
  void search();
}, {flush:"sync"});
watch([searchTitle, () => slash.open], () => {
  cancelEarlyEnter();
  if (creating.value && !composing.value) void search();
}, {flush:"sync"});
function beginEdit(task:Task){
  if(busy.value||pending.value||composing.value)return;
  const query=matchedQuery;
  if (!query || query !== searchTitle.value || !matches.value.some(row=>row.id===task.id)) return;
  smart.suspend();
  resetSearch();
  edit.value={expected:task,title:task.title,dueDate:task.dueDate??"",dueTime:task.dueTime??"",completed:task.completed,query};
  conflict.value=false;issue.value="";notice.value="";
  void nextTick(()=>editInput.value?.focus());
}
function backToSearch(){
  if(busy.value||pending.value)return;
  edit.value=null;conflict.value=false;issue.value="";notice.value="";void search();focusInput();
}
function activate(){
  if(busy.value)return;
  if(pending.value){if (!retryLocked.value) void write();return;}
  if (slash.open) { slash.choose(); return; }
  if (showLink.value) { linkPanel.value?.add(); return; }
  if (showBug.value) { void bugPanel.value?.read(); return; }
  if(searching.value||searchIssue.value||composing.value||smart.busy)return;
  const task=selectedTask.value;
  if(task)beginEdit(task);else void add();
}

let appearanceRequest=0;
let closed=false;
const unlisteners:UnlistenFn[]=[];
function focusInput() {
  void nextTick(() => {
    if (batchText.value && !pending.value) return;
    const target = pending.value ? submitButton : edit.value ? editInput : input;
    target.value?.focus();
  });
}
async function refreshAppearance(){
  const sequence=++appearanceRequest;
  appearance.value={...appearance.value,remindersEnabled:undefined};
  try{
    const value=await invoke<QuickAppearance>("quick_entry_appearance");
    if(closed||sequence!==appearanceRequest)return;
    const valid=["opaque","liquidGlass","vibrancy","mica"].includes(value?.material)
      && ["system","light","dark"].includes(value?.theme)
      && ["system","dense","opaque"].includes(value?.surface)
      && (value?.remindersEnabled === undefined || typeof value.remindersEnabled === "boolean");
    appearance.value=valid?value:fallbackAppearance;
  }catch{
    if(!closed&&sequence===appearanceRequest)appearance.value={...appearance.value,material:"opaque",surface:"opaque"};
  }
}
function focusEntry(){void smart.refresh();focusInput();void refreshAppearance();resize(expandedHeight.value);}
async function configureYunxiao() {
  if (busy.value || pending.value || !showBug.value) return;
  busy.value = true;
  issue.value = "";
  try {
    // Keep only the user's draft. Returning must not trigger a read or write.
    await shortcutApi.configureYunxiao();
  } catch {
    issue.value = "未能切换窗口。请在主窗口「执行中心 → 连接」配置云效。";
  } finally {
    busy.value = false;
  }
}
async function close(automationCommand?: string){
  smart.suspend();
  cancelEarlyEnter();
  if(busy.value){notice.value="正在保存，请稍候。";return;}
  busy.value=true;
  try{
    if (automationCommand) await shortcutApi.quickAutomation(automationCommand);
    else await shortcutApi.hide(pending.value!==null);
    // An uncertain write is not a fresh request. Closing may hide it but
    // reopening retains the same operation receipt for a safe retry.
    if (!pending.value) {
      batchText.value = "";
      edit.value = null;
      conflict.value = false;
      resetSearch();
      // Failed Chrome previews keep the URL in memory, never the window choice or approval.
      if (bugPanel.value?.retainLink) bugPanel.value.discard();
      else draft.value = "";
      issue.value = "";
      notice.value = "";
    }
  }catch(error){issue.value=String(error);}
  finally{busy.value=false;}
}
function paste(event: ClipboardEvent) {
  if (busy.value || pending.value || composing.value || edit.value || batchText.value) return;
  if (handleSlashPaste(event)) return;
  const text = getBatchPaste(event);
  if (!text) {
    if (bugVia.value !== "chrome") return;
    const pasted = takeBugPaste(event);
    if (!pasted) return;
    const { url, browser } = pasted;
    cancelEarlyEnter();
    // A trusted full-link paste is a fresh gesture, even during the post-rejection click guard.
    retryLocked.value = false;
    draft.value = url;
    void nextTick(() => {
      if (!closed && showBug.value) bugPanel.value?.readPaste(url, browser);
    });
    return;
  }
  resetSearch();
  issue.value = "";
  batchText.value = text;
}
function cancelBatch() {
  batchText.value = "";
  issue.value = "";
  void search();
  focusInput();
}
async function submitNew(request: QuickEntryRequest) {
  if (busy.value || pending.value) return;
  pending.value = { kind: "create", request, keepDraft: !!batchText.value && !!draft.value.trim() };
  resetSearch();
  await write();
}
function addLink(url: string, title: string, deadline: Deadline) {
  if (!showLink.value || url !== draft.value.trim()) return;
  void addBatch([{ id: operationId(), title, ...deadline }]);
}
function linkBug(url: string, token: string, day: string, source?: string) {
  if (closed || busy.value || pending.value || !showBug.value || url !== bugUrl.value || day !== localDay()) return;
  pending.value = {kind:"bug", source, request:{token,operationId:operationId(),id:operationId(),day}};
  void write();
}
function addBatch(items: NewTask[]) {
  return submitNew({ operationId: operationId(), day: localDay(), items });
}
async function add(merge?: Task){
  if(slash.open||busy.value||composing.value||pending.value||batchText.value||smart.busy||smart.reviewing)return;
  clock.value = new Date();
  const { dueDate, dueTime } = newDeadline.value;
  if (manual.value && !validateFields(dueDate, dueTime)) return;
  if (smart.needsBoundaryReview && previewEntry.value) {
    smart.inspect(previewEntry.value);
    return;
  }
  smart.suspend();
  const title=newTitle.value;
  if(!title)return;
  if(Array.from(title).length>2000){issue.value="待办不能超过 2000 个字符";return;}
  const schedule=scheduleFor(detected.value,remindBefore.value);
  const item:NewTask={id:operationId(),title,dueDate:dueDate||null,dueTime:dueTime||null,...(schedule?{schedule}:{})};
  if (merge) return submitNew({operationId:operationId(),day:today.value,merge:{expected:merge,item}});
  if (schedule || !dueDate) return addBatch([item]);
  await submitNew({ operationId: operationId(), day: today.value, ...item, dueDate });
}
function clearTime() {
  if (!deadlineFields.value || busy.value || pending.value || conflict.value) return;
  deadlineFields.value.dueTime = "";
  // A partially filled native control can already have an empty model value.
  if (editTimeInput.value) editTimeInput.value.value = "";
  if (issue.value === timeError) issue.value = "";
}
function dateChanged(event: Event) {
  const field = event.currentTarget as HTMLInputElement;
  if (!field.value && !field.validity.badInput) clearTime();
  if (issue.value === dateError) issue.value = "";
}
function validateFields(dueDate: string, dueTime: string) {
  // Native date inputs can represent years beyond the SQLite contract, and
  // a partially entered date can have an empty value but badInput=true.
  const dateControl=editDateInput.value;
  if(!dateControl||!dateControl.validity.valid||dateControl.value!==dueDate
    ||(dueDate!==""&&!validCalendarDate(dueDate))){
    issue.value=dateError;
    dateControl?.focus();
    return false;
  }
  const timeControl = editTimeInput.value;
  if (!timeControl || !timeControl.validity.valid || timeControl.value !== dueTime
      || !validDeadline(dueDate || null, dueTime || null)) {
    issue.value = timeError;
    timeControl?.focus();
    return false;
  }
  return true;
}
async function saveEdit(){
  if(busy.value||composing.value||!edit.value||conflict.value)return;
  if(pending.value){await write();return;}
  const {expected,title,dueDate,dueTime,completed,query}=edit.value;
  if(!title.trim()||Array.from(title.trim()).length>2000){issue.value=titleError;return;}
  if (!validateFields(dueDate, dueTime)) return;
  const repeat = expected.schedule?.repeat;
  if (repeat && (!dueDate || (repeat.until && dueDate > repeat.until))) {
    issue.value = "请先在清单的「计划与提醒」中调整或停止重复，再更改截止日期。";
    editDateInput.value?.focus();
    return;
  }
  pending.value={kind:"edit",request:{
    operationId:operationId(),day:localDay(),query,expected:{...expected},title:title.trim(),
    dueDate:dueDate||null,dueTime:dueTime||null,completed,
  }};
  await write();
}
async function write(){
  if(busy.value||!pending.value)return;
  busy.value=true;issue.value="";notice.value="";
  const receipt=pending.value;
  try{
    if(receipt.kind==="create")await shortcutApi.submit(receipt.request);
    else if(receipt.kind==="bug")await startBug(receipt.request);
    else {
      const result=await shortcutApi.edit(receipt.request);
      if(result==="conflict"){
        pending.value=null;conflict.value=true;
        issue.value="待办已在其他窗口修改或删除。请返回搜索重新选择；本次没有保存。";
        return;
      }
      if(result==="invalidDate"||result==="invalidTime"||result==="invalidTitle"){
        // Only an explicit native no-write result can release this receipt.
        const field = editFields[result];
        pending.value=null;
        issue.value=field.message;
        void nextTick(()=>field.input.value?.focus());
        return;
      }
      if(result!=="saved")throw Error("无法确认编辑回执");
    }
    if (receipt.kind==="create" && !batchText.value && smart.prefs?.learn && remindBefore.value &&
        (!smart.generated || smart.edited || chosenLead.value)) recordLead(sceneIcon(newTitle.value),remindBefore.value);
    batchText.value = "";
    pending.value = null;
    if (receipt.kind === "create" && receipt.keepDraft) {
      // A separate batch import must not consume a partially written single task.
      notice.value = "批量待办已保存，原草稿已保留。";
      void nextTick(() => { void search(); focusInput(); });
      return;
    }
    edit.value=null;draft.value="";
    if (receipt.kind === "bug" && receipt.source) {
      notice.value = receipt.source;
      return;
    }
    notice.value=receipt.kind==="edit"?"已保存待办":"已加入待办";
  }catch(error){
    const message = String(error);
    if (receipt.kind === "bug" && message.startsWith("YUNXIAO_REJECTED:")) {
      pending.value = null;
      guardRetry();
      issue.value = message.slice("YUNXIAO_REJECTED:".length).trim() || `联动未生效，请重新读取云效${yunxiaoType(bugUrl.value)}。`;
      focusInput();
    } else if (receipt.kind === "create" && "merge" in receipt.request && message.startsWith("TASK_CONFLICT:")) {
      pending.value = null;
      issue.value = message.slice("TASK_CONFLICT:".length).trim();
      void nextTick(()=>{void search();focusInput();});
    } else if (receipt.kind === "create" && "items" in receipt.request && message.startsWith("BATCH_REJECTED:")) {
      pending.value = null;
      issue.value = message.slice("BATCH_REJECTED:".length).trim();
    } else {
      // The immutable pending request is now the only valid retry, even after hiding this window.
      if (receipt.kind === "bug") {
        guardRetry();
        issue.value = "云效联动状态未确认。请重试原待办，不会重复创建。";
      } else issue.value = "保存状态未确认；请重试原操作，不会重复保存。" + message;
    }
    return;
  }
  finally{busy.value=false;}
  await close();
}
function keys(event:KeyboardEvent){
  if(isCompositionKey(event,composing.value))return;
  if(event.key==="Enter"&&event.repeat){event.preventDefault();return;}
  if (event.target === input.value && showCommands.value && slash.keydown(event)) return;
  if(event.key==="Escape"){
    event.preventDefault();
    if (showLink.value && linkPanel.value?.escape()) return;
    if(edit.value&&!busy.value&&!pending.value)backToSearch();else void close();
    return;
  }
  if(event.target===input.value&&showingResults.value&&["ArrowUp","ArrowDown"].includes(event.key)){
    event.preventDefault();
    const count=matches.value.length+1;
    selected.value=(selected.value+(event.key==="ArrowDown"?1:count-1))%count;
    void nextTick(()=>document.querySelector("#quick-option-"+selected.value)?.scrollIntoView({block:"nearest"}));
  }
  if(event.key==="Enter"&&event.target===input.value){
    event.preventDefault();
    if (searching.value) enterForQuery = querySequence;
    else activate();
  }
}
function receiveLink(raw: unknown) {
  if (closed || typeof raw !== "string" || raw.length > 2000 || (!isBugUrl(raw) && !webLink(raw))) return;
  // Only a blank idle bar may accept a link from the main window.
  if (busy.value || composing.value || edit.value || batchText.value || pending.value || draft.value) {
    if (draft.value.trim() !== raw) notice.value = heldLink;
    return;
  }
  cancelEarlyEnter();
  draft.value = raw;
  focusInput();
}
async function connect(event:string,handler:()=>void){
  try{const unlisten=await listen(event,handler);if(closed)unlisten();else unlisteners.push(unlisten);}
  catch{/* DOM focus and the on-page close button remain available. */}
}
onMounted(()=>{
  narrow.addEventListener("change",updateWidth);
  window.addEventListener("focus",gainedFocus);
  window.addEventListener("blur",lostFocus);
  document.addEventListener("click",protectActions,true);
  document.addEventListener("click",clearFocusNotice);
  document.addEventListener("submit",protectActions,true);
  // Registration failure leaves typing available. The sender can retry.
  void shortcutApi.listenLinks(receiveLink).catch(() => {});
  void connect("quick-entry-focus",focusEntry);
  void connect("quick-entry-appearance-changed",()=>void refreshAppearance());
  void connect("quick-entry-close-requested",()=>void close());
  focusEntry();
});
onBeforeUnmount(()=>{
  narrow.removeEventListener("change",updateWidth);
  closed=true;window.removeEventListener("focus",gainedFocus);
  window.removeEventListener("blur",lostFocus);
  document.removeEventListener("click",protectActions,true);
  document.removeEventListener("click",clearFocusNotice);
  document.removeEventListener("submit",protectActions,true);
  for(const stop of unlisteners)stop();
});
</script>
<template>
  <main class="quick" :class="{ matching: showingResults }" :data-material="appearance.material"
    :data-theme="appearance.theme" :data-surface="appearance.surface" @keydown="keys" @pointerdown.capture="onQuickPointerDown">
    <div class="window-grip" aria-hidden="true" title="拖动快速录入窗口"></div>
    <BatchPreview v-if="batchText" :text="batchText" :pending="!!pending" :busy="busy" :error="issue"
      @cancel="cancelBatch" @confirm="addBatch" />
    <form v-if="!edit" id="quick-create" class="entry" novalidate @submit.prevent="searchIssue?add():activate()">
      <span class="entry-icon" title="拖动快速录入窗口"><UiIcon name="check-square" :size="21" /></span>
      <input id="quick-title" ref="input" v-model="draft" class="title-input" role="combobox" aria-label="今天要做什么？"
        :readonly="busy||!!pending" autocomplete="off" :placeholder="stacked ? '待办或 / 指令' : '添加或搜索待办，输入 / 查看指令'"
        aria-autocomplete="list" :aria-busy="searching" :aria-expanded="showCommands || showingResults"
        :aria-controls="showCommands ? slash.listId : showingResults?'quick-results':undefined"
        :aria-activedescendant="showCommands ? slash.activeId : showingResults?'quick-option-'+selected:undefined" aria-describedby="quick-info"
        @paste="paste" @blur="cancelEarlyEnter" @compositionstart="composing=true;resetSearch()" @compositionend="composing=false;search()" />
      <div class="hint">
        <button v-if="creating && !manual && !detected && !composing && !showBug && !showLink && !slash.open" type="button" class="time-toggle"
          aria-label="设置时间" title="设置新待办的时间，默认为今天" @click="setDeadline">
          <UiIcon name="calendar" :size="17" /><span v-if="!stacked">今天</span>
        </button>
        <button v-else-if="manual && creating" type="button" class="cancel" @click="cancelDetection">
          {{ detected ? '保留原文' : '取消设置' }}
        </button>
        <span v-if="showingResults && !stacked" class="directions" aria-hidden="true" title="上下键选择">
          <UiIcon name="arrow-up" :size="14" /><UiIcon name="arrow-down" :size="14" />
        </span>
        <button v-if="showCommands" type="submit" class="submit primary" :disabled="busy || retryLocked" aria-label="预览所选指令">
          {{ busy ? "打开中…" : "预览" }}<UiIcon name="arrow-return" :size="15" />
        </button>
        <button v-else-if="!showBug && !showLink" ref="submitButton" type="submit" class="submit" :class="{ retry: pending, primary: !pending }"
          :disabled="busy||composing||retryLocked||(!pending&&(!draft.trim()||searching||smart.busy))"
          :aria-label="busy?'保存中…':pending?'重试原待办':selectedTask?'编辑待办':'新建待办'"
          :title="selectedTask ? '回车编辑所选待办' : pending ? '重试原待办' : searchIssue ? '添加待办' : '回车添加待办'">
          <template v-if="busy||pending">{{busy?"保存中…":"重试原待办"}}</template>
          <template v-else>
            {{ selectedTask ? '编辑' : '添加' }}<UiIcon v-if="!searchIssue" name="arrow-return" :size="15" />
          </template>
        </button>
        <button class="close" type="button" :disabled="busy" aria-label="关闭快速输入" title="关闭快速输入 (Esc)" @click="close()">
          <UiIcon name="x" :size="18" />
        </button>
      </div>
    </form>
    <SlashCommands v-if="showCommands" :slash="slash" :disabled="busy || retryLocked" />
    <!-- The batch dialog temporarily covers the editable web draft. -->
    <QuickLink v-if="linkUrl && (showLink || batchText)" v-show="showLink" ref="linkPanel" :key="draft.trim()" :url="linkUrl" :raw="draft.trim()"
      :can-use-chrome="canUseChrome" :disabled="busy || retryLocked || !!batchText" @add="addLink"/>
    <QuickYunxiao v-if="showBug" ref="bugPanel" :key="bugUrl" :url="bugUrl" :day="today"
      :via="bugVia" @update:via="bugVia=$event;issue=''" :can-use-chrome="canUseChrome"
      :disabled="busy || retryLocked" @read="issue=''" @plain="add()" @start="linkBug" @connect="configureYunxiao"/>
    <div v-if="creating && ((!manual && detected) || alarm)" class="schedule">
      <template v-if="!manual && detected">
        <button type="button" class="detected" title="调整日期和时间" @click="setDeadline">
          <UiIcon name="calendar-check" :size="16" />
          {{ newDeadline.dueDate ? shortDateLabel(newDeadline.dueDate, today, true, newDeadline.dueTime) : '无截止日期' }}
        </button>
        <span class="preview-title" :title="newTitle">
          <UiIcon v-if="taskIcon(detected)" :name="taskIcon(detected) ?? 'sparkles'" :size="14"/>
          <span>{{ newTitle }}</span>
        </span>
      </template>
      <button v-if="offeredLead" class="early suggestion" type="button"
        :aria-label="'提前' + offeredLead + '分钟提醒'" :aria-pressed="!!chosenLead"
        :title="chosenLead ? '取消提前提醒' : '为新待办添加提醒'" @click="toggleLead">
        <UiIcon :name="sceneIcon(newTitle) ?? 'bell'" :size="14" />
        <template v-if="chosenLead">
          {{ alarm }}{{ appearance.remindersEnabled===false ? '（已关闭）' : '' }}
          <UiIcon name="x" :size="13" />
        </template>
        <template v-else>提前{{ offeredLead }}分提醒</template>
      </button>
      <span v-else-if="alarm" class="early">
        <UiIcon name="bell" :size="14" />{{ alarm }}{{ appearance.remindersEnabled===false ? '（已关闭）' : '' }}
      </span>
      <button v-if="!manual" type="button" class="cancel" @click="cancelDetection">保留原文</button>
    </div>
    <div v-if="linkHint" class="link-hint" role="status">
      <template v-if="correction">
        <span :title="correction">{{ correction }}</span>
        <button type="button" :disabled="busy || retryLocked" @click="applyCorrection">修正网址</button>
      </template>
      <template v-else>请核对链接，使用完整的 https:// 地址。</template>
    </div>
    <SmartStrip v-else-if="creating && !composing && !batchText && !showBug && !showLink && !slash.open" :smart="smart" :today="today" :disabled="busy"
      :duplicate="duplicate" :preview="previewEntry" @apply="editEntry" @merge="add" @focus="focusInput"/>
    <form v-if="edit" id="quick-editor" class="editor" aria-label="编辑待办" novalidate @submit.prevent="saveEdit">
      <div class="editor-title">
        <span class="entry-icon" title="拖动快速录入窗口"><UiIcon name="edit" :size="19" /></span>
        <input ref="editInput" v-model="edit.title" class="title-input" aria-label="标题" placeholder="待办标题"
          :readonly="busy||!!pending||conflict" :aria-invalid="issue===titleError" aria-describedby="quick-info"
          @input="issue===titleError&&(issue='')"
          @compositionstart="composing=true" @compositionend="composing=false" />
      </div>
      <label class="completion">
        <input type="checkbox" class="task-check" v-model="edit.completed" :disabled="busy||!!pending||conflict" />已完成
      </label>
    </form>
    <div v-if="deadlineFields && (edit || creating)" class="deadline">
      <div class="date-field">
        <input ref="editDateInput" type="date" :required="!edit" :form="edit ? 'quick-editor' : 'quick-create'" aria-label="截止日期" min="0001-01-01" max="9999-12-31"
          v-model="deadlineFields.dueDate" :disabled="busy||!!pending||conflict" :aria-invalid="issue===dateError"
          :aria-describedby="issue===dateError?'quick-info':undefined" @input="dateChanged" />
        <span class="date-caption" aria-hidden="true">
          <UiIcon name="calendar" :size="18" />
          {{ shortDateLabel(deadlineFields.dueDate,today,edit?.completed) }}
          <UiIcon name="chevron-down" :size="15" />
        </span>
      </div>
      <div class="date-field time-field">
        <input ref="editTimeInput" type="time" :form="edit ? 'quick-editor' : 'quick-create'" step="60" aria-label="截止时间"
          v-model="deadlineFields.dueTime" :disabled="busy||!!pending||conflict||!deadlineFields.dueDate"
          :aria-invalid="issue===timeError" :aria-describedby="issue===timeError?'quick-info':undefined"
          @input="issue===timeError&&(issue='')" />
        <span class="date-caption" aria-hidden="true">
          <UiIcon name="clock" :size="18" />
          <span>{{ deadlineFields.dueDate ? deadlineFields.dueTime || '不设时间' : '先选日期' }}</span>
          <UiIcon v-if="!deadlineFields.dueTime" name="chevron-down" :size="15" />
        </span>
        <button v-if="deadlineFields.dueTime||issue===timeError" type="button" aria-label="清除截止时间"
          :disabled="busy||!!pending||conflict||!deadlineFields.dueDate" @click="clearTime(); editTimeInput?.focus()">
          <UiIcon name="x" :size="16" />
        </button>
      </div>
    </div>
    <QuickTimes v-if="deadlineFields && (edit || creating)" :today="today" :now="now" :time="deadlineFields.dueTime" tomorrow
      :disabled="busy||!!pending||conflict" @choose="deadlineFields.dueDate=$event.dueDate||'';deadlineFields.dueTime=$event.dueTime||'';issue=''"/>
    <div v-if="showingResults" id="quick-results" class="results inset-scroll" :class="{ scrolling }" @scroll="onScroll" role="listbox" aria-label="匹配的待办">
      <button :id="'quick-option-'+matches.length" class="new-result" type="button" role="option" tabindex="-1"
        aria-label="新建待办" :aria-description="newTitle" :aria-selected="selected===matches.length"
        :disabled="busy" @click="add()">
        <UiIcon name="plus" :size="22" /><span class="result-title">新建「{{newTitle}}」</span>
      </button>
      <button v-for="(task,index) in matches" :id="'quick-option-'+index" :key="task.id" type="button"
        class="result" :class="{ completed: task.completed }" role="option" tabindex="-1" :aria-selected="selected===index"
        :disabled="busy" @click="beginEdit(task)">
        <span class="indicator"><UiIcon v-if="task.completed" name="check" :size="17" /></span>
        <span class="result-title">{{task.title}}</span>
        <span class="result-state">{{task.completed?"已完成":"待完成"}}</span>
        <span class="result-date">{{shortDateLabel(task.dueDate,today,task.completed,task.dueTime,now)}}</span>
      </button>
    </div>
    <p v-if="(!batchText || pending) && (issue||searchIssue)" id="quick-info" class="error" :class="{ warning: conflict||pending||searchIssue }" role="alert">
      <UiIcon name="circle-alert" :size="18" /><span>{{issue||searchIssue}}</span>
    </p>
    <p v-else-if="notice" id="quick-info" role="status">{{notice}}</p>
    <p v-else-if="reminderOff" id="quick-info" class="reminder-off" role="status">
      <UiIcon name="bell" :size="16" />到期提醒未开启
    </p>
    <p v-else id="quick-info" class="sr-only" role="status">
      {{searching?"搜索中…":edit?"仅保存后生效":showCommands||showingResults?"上下键选择，Enter 打开所选项":"新建默认今天"}}
    </p>
    <div v-if="edit" class="edit-actions">
      <button type="button" :class="{ retry: conflict }" :disabled="busy||!!pending" @click="backToSearch"><UiIcon name="chevron-left" :size="16" />返回搜索</button>
      <button ref="submitButton" type="submit" form="quick-editor" class="submit primary" :disabled="busy||conflict||!edit.title.trim()">
        <UiIcon :name="pending ? 'refresh' : 'check'" :size="16" />{{busy?"保存中…":pending?"重试原操作":"保存修改"}}
      </button>
    </div>
  </main>
</template>
<style scoped>
.quick {
  position:relative;
  display:flex;
  flex-direction:column;
  justify-content:safe center;
  gap:12px;
  height:100vh;
  min-width:0;
  overflow:auto;
  padding:14px 16px;
  border:1px solid var(--hairline);
  border-radius:var(--radius-panel);
  background:var(--base);
  color:var(--text);
}
.quick[data-material="liquidGlass"][data-surface="system"] { background:var(--glass); }
.quick[data-material="vibrancy"][data-surface="system"] { background:var(--vibrant); }
.quick[data-material="mica"][data-surface="system"] { background:var(--mica); }
.quick:not([data-material="opaque"])[data-surface="dense"] { background:color-mix(in srgb,var(--base) 97%,transparent); }
.quick.matching { justify-content:flex-start; }
.link-hint { display:flex; flex:none; align-items:center; gap:8px; font-size:13px; color:var(--muted); }
.link-hint span { flex:1; min-width:0; line-height:1.4; max-height:4.2em; overflow:auto; word-break:break-all; }
.link-hint button { flex:none; min-height:32px; color:var(--brand-ink); background:var(--soft); padding:4px 8px; }
.window-grip,.entry-icon,.quick :deep(dialog > header) { cursor:grab; -webkit-user-select:none; user-select:none; }
.window-grip {
  position:absolute;
  inset:0 16px auto;
  height:12px;
  display:grid;
  place-items:center;
}
.window-grip::before {
  content:"";
  width:36px;
  height:3px;
  border-radius:3px;
  background:var(--control-border);
  opacity:.55;
}
.window-grip:hover::before { opacity:1; }
.entry,.editor-title,.editor,.completion,.hint,.directions,.hint button {
  display:flex;
  align-items:center;
  min-width:0;
}
.entry,.editor-title,.editor { gap:10px; flex-shrink:0; }
.entry-icon {
  display:grid;
  flex-shrink:0;
  place-items:center;
  width:34px;
  height:34px;
  color:var(--brand-ink);
}
.title-input {
  flex:1;
  min-width:0;
  padding:4px 2px;
  font-size:17px;
  line-height:1.45;
  caret-color:var(--brand);
}
.hint { flex-shrink:0; gap:6px; font-size:13px; color:var(--muted); }
.hint button,.directions { justify-content:center; gap:5px; min-height:32px; padding:5px 9px; white-space:nowrap; }
.hint .close { width:32px; padding:0; }
.hint .time-toggle { color:var(--brand-ink); }
.hint .time-toggle:enabled:hover,.hint .cancel:enabled:hover { background:var(--option-hover); color:var(--brand-ink); }
.hint .submit { padding-inline:12px; }
.directions { gap:0; padding-inline:0; }
.hint .retry,.edit-actions .retry { background:var(--brand-soft); color:var(--brand-ink); font-weight:600; }
/* The title has no separate field frame in the floating input bar. */
@supports selector(:has(*)) {
  .quick:has(.entry input:focus-visible) { box-shadow:inset 0 0 0 2px var(--focus); }
  .entry input:focus-visible { outline:none; }
}
.schedule,.schedule button,.early { display:flex; align-items:center; gap:6px; }
.schedule { flex-shrink:0; color:var(--muted); font-size:13px; }
.schedule button { flex:none; min-height:30px; padding:3px 9px; }
.schedule button:hover { background:var(--option-hover); color:var(--brand-ink); }
.schedule button.detected { color:var(--brand-ink); font-variant-numeric:tabular-nums; }
.preview-title { flex:1; min-width:0; display:flex; align-items:center; gap:4px; }
.preview-title span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.schedule .cancel { margin-left:auto; }
.suggestion { justify-self:start; border:1px solid var(--hairline); background:var(--field); }
.suggestion[aria-pressed="true"] { background:var(--brand-soft); border-color:var(--brand); }
.early { flex:none; font-size:12px; color:var(--brand-ink); white-space:nowrap; }
.results {
  display:flex;
  flex-direction:column;
  gap:3px;
  min-height:99px;
}
.results button {
  display:flex;
  align-items:center;
  flex-shrink:0;
  min-height:48px;
  gap:12px;
  padding:6px 12px;
  font-size:14px;
  line-height:1.4;
  text-align:left;
  border:1px solid transparent;
  border-radius:var(--radius-group);
}
.results button:focus-visible { outline-offset:-2px; }
.result-title { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.indicator {
  display:grid; place-items:center; flex:none; width:20px; height:20px;
  border:1.5px solid var(--control-border); border-radius:50%;
}
.quick[data-material="mica"] :is(.indicator,.task-check) { border-radius:var(--radius-control); }
.completed .indicator { color:var(--accent-text); background:var(--accent-fill); border-color:var(--accent-fill); }
.result-state,.result-date { color:var(--muted); font-size:12px; white-space:nowrap; }
.result-date { min-width:5em; text-align:right; font-variant-numeric:tabular-nums; }
.new-result { font-weight:500; }
.results button[aria-selected="false"]:hover:enabled { background:var(--option-hover); }
.new-result[aria-selected="false"] .ui-icon { color:var(--brand-ink); }
.results button[aria-selected="true"] {
  color:var(--selection-fg);
  background:var(--selection-bg);
  border-color:var(--selection-border);
  font-weight:550;
}
.result[aria-selected="true"] .indicator { border-color:var(--selection-fg); }
.completed[aria-selected="true"] .indicator { color:var(--selection-bg); background:var(--selection-fg); }
.result:is(:hover,[aria-selected="true"]) :is(.result-state,.result-date) { color:inherit; }
.result[aria-selected="true"] .result-state { background:var(--selection-bg); }
.edit-actions button:hover:not(:disabled,.primary) { box-shadow:inset 0 0 0 1px var(--tint-line); }
.editor { flex-wrap:wrap; gap:10px; }
.editor-title { flex:1; }
.deadline { display:grid; grid-template-columns:1.1fr 1fr; width:100%; gap:10px; }
.date-field {
  display:grid;
  min-width:0;
  min-height:38px;
  background:var(--field);
  border:1px solid var(--outline);
  border-radius:var(--radius-field);
  font-size:13px;
}
.date-field input,.date-caption { grid-area:1/1; min-width:0; padding:6px 8px; }
.time-field { grid-template-columns:minmax(0,1fr) auto; align-items:stretch; }
.time-field input { font-variant-numeric:tabular-nums; }
.time-field input:disabled + .date-caption { opacity:.54; }
.time-field button { display:grid; place-items:center; padding:4px; min-width:28px; }
.time-field button:focus-visible { outline-offset:0; }
.time-field .date-caption span { flex:1; text-align:center; }
.date-caption {
  display:none;
  align-items:center;
  justify-content:space-between;
  gap:3px;
  font-size:13px;
  pointer-events:none;
}
/* Keep incomplete dates and the focused native date editor visible. */
.date-field input:is(:valid,:disabled):not(:focus,[aria-invalid="true"]) { opacity:0; }
.date-field input:enabled:valid:not(:focus) { cursor:pointer; }
.date-field input:is(:valid,:disabled):not(:focus,[aria-invalid="true"]) + .date-caption { display:flex; }
.date-field:hover { border-color:var(--control-border); }
.quick input[aria-invalid="true"] { color:var(--danger); outline:2px solid var(--danger); }
.completion { gap:8px; min-height:38px; font-size:13px; cursor:pointer; }
.completion input { width:24px; height:24px; }
.edit-actions {
  display:grid;
  grid-template-columns:1fr 1fr;
  gap:12px;
  padding-top:12px;
  border-top:1px solid var(--hairline);
}
.edit-actions button {
  display:flex;
  align-items:center;
  justify-content:center;
  gap:6px;
  min-height:40px;
  font-size:13px;
}
.edit-actions button:not(.primary,.retry) { border:1px solid var(--outline); background:var(--soft); }
.quick p { margin:0; overflow-wrap:anywhere; font-size:13px; line-height:1.5; }
.error { display:flex; gap:7px; min-height:32px; overflow:auto; border-radius:var(--radius-group); padding:6px 8px; color:var(--danger); background:var(--error-surface); }
.error.warning { color:var(--warning); background:var(--warning-surface); }
.reminder-off { display:flex; align-items:center; gap:6px; color:var(--warning); }
.error span { min-width:0; }

@media(max-width:480px) {
  .quick { padding:12px; gap:10px; }
  .entry,.editor-title,.hint,.hint button { gap:4px; }
  .entry-icon { width:29px; height:29px; }
  .title-input { font-size:16px; }
  .hint { font-size:12px; }
  .hint button { padding:4px 6px; }
  .hint .submit { padding-inline:8px; }
  .hint .time-toggle,.hint .close { width:30px; }
  .schedule { display:grid; grid-template-columns:auto minmax(0,1fr) auto; }
  .schedule button { font-size:12px; padding-inline:7px; }
  .schedule .early { grid-row:2; grid-column:1/-1; padding-inline:5px; }
  .schedule .early:only-child { grid-row:1; }
  .results button { gap:8px; padding-inline:6px; }
  .result-date { min-width:0; }
  .deadline { gap:6px; }
  .date-field input,.date-caption { padding-inline:5px; }
  .time-field .date-caption { gap:4px; }
  .edit-actions { gap:9px; padding:12px 0 0; }
}
@media(max-height:150px) {
  .quick { padding-block:10px; gap:8px; }
}
@media(prefers-contrast:more),(prefers-reduced-transparency:reduce) {
  .quick[data-material][data-surface] { background:var(--base); }
}
@media(forced-colors:active) {
  .quick[data-material][data-surface] { background:Canvas; color:CanvasText; border-color:CanvasText; }
  .quick button,.quick .error,.indicator { border-color:CanvasText; }
  .quick:has(.entry input:focus-visible) { outline:2px solid Highlight; outline-offset:-2px; }
  .quick input:focus-visible,.quick button:focus-visible { outline-color:Highlight; }
  .results button[aria-selected="true"] {
    --selection-bg:Highlight;
    --selection-fg:HighlightText;
    --selection-border:Highlight;
    forced-color-adjust:none;
  }
  .result[aria-selected="true"] .indicator { border-color:HighlightText; }
  .result[aria-selected="true"] .result-state { background:transparent; }
}
</style>
