<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import SettingsPanel from "./SettingsPanel.vue";
import AiPanel from "./AiPanel.vue";
import { defaultDisplay, focusLabels } from "./preferences";
import type { PreferencesState, ViewMode, FocusMode } from "./preferences";
import type { UpdateStatus } from "./update";
import type { AiAction } from "./assistant";
import DateControl from "./DateControl.vue";
import TaskRow from "./TaskRow.vue";
import FocusTitle from "./FocusTitle.vue";
import UiIcon from "./UiIcon.vue";
import AnchoredPopover from "./AnchoredPopover.vue";
import { desktop } from "./desktop";
import { shortcutApi } from "./shortcut";
import type { WindowMaterial } from "./desktop";
import { isCompositionKey, localDay, nextDay, operationId, unfinished, focusedTasks, dateLabel, priorityLabels } from "./tasks";
import type { Backup, Mutation, Snapshot, Task } from "./tasks";

interface Pending {
  id: string;
  operation: Mutation;
  done: () => void;
}

const available = desktop.available();
const tasks = ref<Task[]>([]);
const today = ref(localDay());
const view = ref<"all" | "today">("all");
const showCompleted = ref(false);
const showCompactCompleted = ref(false);
const input = ref<HTMLInputElement>();
const draft = ref("");
const draftDate = ref<string | null>(today.value);
const customDraftDate = ref(false);
const composing = ref(false);
const loaded = ref(false);
const loading = ref(false);
const busy = ref(false);
const pending = shallowRef<Pending | null>(null);
const issue = ref("");
const notice = ref("");
const undo = shallowRef<Mutation | null>(null);
const pinned = ref(false);
const prefs = ref<PreferencesState>({display:{...defaultDisplay},launchAtLogin:null});
const settingsPanel=ref(false);
const settingsTab=ref<"display"|"about">("display");
const updateStatus=ref<UpdateStatus|null>(null);
const rowEdits=ref(new Set<string>());
function setRowEditing(id:string,active:boolean){if(active)rowEdits.value.add(id);else rowEdits.value.delete(id);}
const hasRowEdits=computed(()=>rowEdits.value.size>0);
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
const compact = computed(()=>["compact","edge"].includes(prefs.value.display.mode) && !settingsPanel.value && !aiPanel.value);
const edge = computed(()=>compact.value && prefs.value.display.mode==="edge");
const modeBusy = ref(false);
const visibleFocusItems = computed(()=>edge.value?focusItems.value.slice(0,1):focusItems.value);
const previewId=ref<string|null>(null);
const previewTask=computed(()=>previewId.value?visibleFocusItems.value.find(task=>task.id===previewId.value):undefined);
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
  const row=Array.from(document.querySelectorAll<HTMLElement>("[data-task-id]")).find(item=>item.dataset.taskId===id);
  const title=row?.querySelector<HTMLElement>(".task-title");
  row?.scrollIntoView({block:"nearest"});
  title?.focus({preventScroll:true});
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
  if(modeBusy.value||locked.value||settingsPanel.value||aiPanel.value)return;
  if(hasRowEdits.value||draft.value.trim()||composing.value){notice.value="请先保存或取消待办草稿，再切换窗口";return;}
  modeBusy.value=true;
  try{await savedPreferences(await desktop.switchDisplay({...prefs.value.display,mode,focus}));menu.value=false;}
  catch(error){issue.value=String(error);}
  finally{modeBusy.value=false;}
}
function cycleFocus(){void switchDisplay(prefs.value.display.mode,prefs.value.display.focus==="priority"?"deadline":"priority");}
function dragHeader(event:PointerEvent){if(event.button!==0||locked.value||(event.target as HTMLElement).closest("button,input,select,textarea"))return;void desktop.dragWindow().catch(()=>{});}
async function snapWindow(){try{await desktop.snapWindow();}catch(error){issue.value=String(error);}}

const focusItems = computed(()=>focusedTasks(tasks.value,today.value,prefs.value.display));
let menuPoll = false;
async function checkMenu(){
  if(!available || menuPoll || locked.value || hasRowEdits.value || settingsPanel.value || aiPanel.value || previewId.value)return;
  menuPoll=true;
  try{const mode=await desktop.modeIntent();if(mode){await switchDisplay(mode);}else if(await desktop.menuIntent()){openSettings();}}catch{/* Current app remains available. */}
  finally{menuPoll=false;}
}
let quickEntryPolling = false;
let lastQuickEntryRevision = 0;
let mutationGeneration = 0;
function canRefreshQuickEntry() {
  return available && loaded.value && !locked.value && !hasRowEdits.value &&
    !settingsPanel.value && !aiPanel.value && !previewId.value;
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
    // Advance only after the corresponding task refresh succeeds.
    lastQuickEntryRevision = revision;
  } catch { /* Retain the previous snapshot; the next poll retries. */ }
  finally { quickEntryPolling = false; }
}
function openSettings(tab:"display"|"about"="display"){if(updateStatus.value?.phase==="installing")return;if(hasRowEdits.value){notice.value="请先完成或取消正在编辑的事项";return;}settingsTab.value=tab;menu.value=false;aiPanel.value=false;settingsPanel.value=true;if(["compact","edge"].includes(prefs.value.display.mode))void desktop.settingsWindow(true).catch(()=>{});}
function closeSettings(){if(updateStatus.value?.phase==="installing")return;settingsPanel.value=false;if(["compact","edge"].includes(prefs.value.display.mode))void desktop.settingsWindow(false).catch(()=>{});}
function applyAi(expected: Task[], operations: AiAction[]) {
  mutate({type:"applyAi",expected,operations},()=>{notice.value="已确认写入 AI 建议";});
}
function pickAiDate(date:string){draftDate.value=date;customDraftDate.value=true;focusInput();}
async function savedPreferences(value:PreferencesState){
  prefs.value=value;
  if(value.display.surface!=="opaque" && opaqueContent.value) {
    opaqueContent.value=false;
    try { localStorage.removeItem(preferenceKey); } catch {}
  }
  try{pinned.value=await desktop.pin();}catch{}
}
const nativeMaterial = ref<WindowMaterial>("opaque");
const preferenceKey = "todo-window-opaque-content-v1";
const opaqueContent = ref(false);
try { opaqueContent.value = localStorage.getItem(preferenceKey) === "yes"; }
catch { /* A blocked preference store must not block the checklist. */ }
const effectiveMaterial = computed(() => opaqueContent.value || prefs.value.display.surface==="opaque" ? "opaque" : nativeMaterial.value);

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
  return `${month}月${day}日 · 周${"日一二三四五六"[weekday]}`;
});
const snapshots = ref<Snapshot[]>([]);
const showSnapshots = ref(false);
const restorePreview = shallowRef<Backup | null>(null);

const installationBlocked=computed(()=>updateStatus.value?.quickEntryBlocked!==false||previewId.value!==null||hasRowEdits.value||draft.value.trim().length>0||composing.value||!loaded.value||loading.value||busy.value||pending.value!==null||restorePreview.value!==null);
const locked = computed(() => modeBusy.value || updateStatus.value?.phase==="installing" || !loaded.value || loading.value || busy.value || pending.value !== null || restorePreview.value !== null);
const visible = computed(() => unfinished(tasks.value, today.value, view.value));
const allCount = computed(() => tasks.value.filter((task) => !task.completed).length);
const todayCount = computed(() => unfinished(tasks.value, today.value, "today").length);
const completed = computed(() => tasks.value.filter((task) => task.completed));
let clock: number | undefined;

function refreshDay() {
  const current = localDay();
  today.value = current;
  // The default date follows local midnight even if an unrelated save is
  // waiting for a receipt. A submitted operation retains its captured date.
  if (!customDraftDate.value && !pending.value) draftDate.value = current;
}

function focusInput() { nextTick(() => input.value?.focus()); }

async function load() {
  if (!available || loading.value) return;
  loading.value = true;
  issue.value = "";
  try {
    tasks.value = await desktop.tasks();
    loaded.value = true;
    try { pinned.value = await desktop.pin(); }
    catch (error) { issue.value = String(error); }
    await readMaterial();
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

function onFocus() {
  refreshDay();
  // A WebView may start before native setup completes; re-read on show/focus.
  void readMaterial();
  void checkMenu();
  void checkQuickEntry();
  if (loaded.value && !locked.value && document.activeElement === document.body) focusInput();
}

onMounted(() => {
  document.addEventListener("keydown",previewEscape,true);
  clock = window.setInterval(()=>{refreshDay();void checkMenu();void checkQuickEntry();void pollUpdate(!initialUpdateCheck&&loaded.value);}, 1000);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", refreshDay);
  void load();
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown",previewEscape,true);
  window.clearInterval(clock);
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", refreshDay);
});

async function retry() {
  const request = pending.value;
  if (!request || busy.value) return;
  busy.value = true;
  issue.value = "";
  try {
    tasks.value = await desktop.mutate(request.id, localDay(), request.operation);
    pending.value = null;
    refreshDay();
    request.done();
  } catch(error) {
    const message=String(error);
    if (request.operation.type==="applyAi" && message.startsWith("AI_PLAN_REJECTED:")) {
      // The database returned a known pre-commit rejection, not an ambiguous
      // lost receipt. Refresh the snapshot and preserve user control.
      pending.value=null;
      issue.value=message.replace("AI_PLAN_REJECTED: ","AI 草案未写入：");
      try {tasks.value=await desktop.tasks();}catch{loaded.value=false;}
    }else{issue.value=message;}
  } finally {
    busy.value = false;
  }
}

function mutate(operation: Mutation, done: () => void = () => {}) {
  if (locked.value) return;
  mutationGeneration++;
  refreshDay();
  pending.value = {
    id: operationId(), operation, done: () => {
      undo.value = null;
      notice.value = "";
      done();
    },
  };
  void retry();
}

function create(event: KeyboardEvent) {
  if (isCompositionKey(event, composing.value)) return;
  event.preventDefault();
  const title = draft.value.trim();
  if (!title || locked.value) return;
  refreshDay();
  mutate({ type: "create", id: operationId(), title, dueDate: draftDate.value }, () => {
    draft.value = "";
    customDraftDate.value = false;
    draftDate.value = today.value;
    focusInput();
  });
}

function postpone(task: Task, dueDate: string | null) {
  if (task.dueDate === dueDate) return;
  const moved = view.value === "today" && (dueDate === null || dueDate > today.value);
  mutate({ type: "reschedule", id: task.id, dueDate }, () => {
    if (moved && !task.completed) {
      notice.value = dueDate === nextDay(today.value) ? "已移至明天" : dueDate ? `已移至 ${dueDate}` : "已移至无日期";
      undo.value = { type: "reschedule", id: task.id, dueDate: task.dueDate };
    }
  });
}

function remove(task: Task) {
  mutate({ type: "delete", id: task.id }, () => {
    notice.value = "已删除";
    undo.value = { type: "undoDelete", task: { ...task } };
  });
}

function undoLast() {
  if (!undo.value) return;
  mutate(undo.value, () => { notice.value = "已撤销"; });
}

async function togglePin() {
  if (locked.value) return;
  busy.value = true;
  issue.value = "";
  try { pinned.value = await desktop.setPin(!pinned.value); }
  catch (error) { issue.value = String(error); }
  finally { busy.value = false; }
}

async function backupAction(action: "export" | "pick" | "snapshots" | number) {
  if (locked.value) return;
  menu.value = false;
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
      if (restorePreview.value) showSnapshots.value = false;
    }
  } catch (error) { issue.value = String(error); }
  finally { busy.value = false; }
}

function confirmRestore() {
  if (!restorePreview.value || busy.value || pending.value) return;
  const backup = restorePreview.value;
  restorePreview.value = null;
  mutate({ type: "restore", backup }, () => {
    notice.value = "已恢复；原清单已备份至本机快照";
    showCompleted.value = false;
    view.value = "all";
  });
}
</script>

<template>
  <main class="todo" :data-material="effectiveMaterial" :data-theme="prefs.display.theme" :data-surface="prefs.display.surface" :class="{compact,edge}">
    <SettingsPanel v-if="settingsPanel" :preferences="prefs" :native-material="nativeMaterial" :initial-tab="settingsTab" :update-status="updateStatus" :installation-blocked="installationBlocked" @update="updateStatus=$event" @saved="savedPreferences" @close="closeSettings" />
    <AiPanel v-else-if="aiPanel" :tasks="tasks" :today="today" :locked="locked" @close="aiPanel=false" @settings="openSettings" @apply="applyAi" @date="pickAiDate" />
    <template v-else-if="compact">
      <header class="header compact-header" :inert="previewId!==null" @pointerdown="dragHeader">
        <div class="focus-heading"><h1 class="sr-only">{{edge?'单项贴条':'专注待办'}}</h1><button class="focus-filter" :aria-label="'切换悬浮排序：'+focusLabels[prefs.display.focus]" @click="cycleFocus" :disabled="locked||modeBusy">{{focusLabels[prefs.display.focus]}} <UiIcon name="chevron-down" :size="14" /></button></div>
        <div class="settings compact-controls">
          <button class="window-control" :aria-label="edge?'展开悬浮窗':'缩为单项贴条'" :title="edge?'展开悬浮窗':'缩为单项贴条'" :disabled="locked||modeBusy" @click="switchDisplay(edge?'compact':'edge')"><UiIcon :name="edge ? 'expand' : 'compact'" /></button>
          <button class="window-control snap-control" aria-label="贴到最近边角" title="贴到最近边角" :disabled="locked||modeBusy" @click="snapWindow"><UiIcon name="snap" /></button>
          <button class="window-control" aria-label="恢复完整清单" title="恢复完整清单" :disabled="locked||modeBusy" @click="switchDisplay('full')"><UiIcon name="expand" /></button>
          <button class="more" aria-label="悬浮窗设置" @click="openSettings()" :disabled="modeBusy"><UiIcon name="ellipsis" /></button>
        </div>
      </header>
      <section class="compact-scroll" :inert="previewId!==null" aria-label="悬浮待办">
      <ul class="compact-list">
        <li v-for="task in visibleFocusItems" :key="task.id">
          <input type="checkbox" :aria-label="'完成：'+task.title" :disabled="locked" :checked="task.completed" @change="($event.target as HTMLInputElement).checked=false;mutate({type:'complete',id:task.id,completed:true})" />
          <span class="compact-title"><FocusTitle :title="task.title" :enabled="prefs.display.marqueeTitles" :locked="locked" :preview-open="previewId!==null" @preview="openTitlePreview(task,$event)" /><small :class="{overdue:!task.completed&&task.dueDate&&task.dueDate<today}">{{dateLabel(task.dueDate,today)}}<template v-if="task.priority !== 'normal'"> · {{priorityLabels[task.priority]}}优先级</template></small></span>
        </li>
      </ul>
      <p v-if="loaded&&!visibleFocusItems.length" class="muted focus-empty">暂无符合条件的待办。<button @click="switchDisplay('full')">展开清单</button></p>
      <button class="completed-toggle compact-completed" type="button" :aria-expanded="showCompactCompleted" :disabled="locked"
        @click="showCompactCompleted = !showCompactCompleted"><UiIcon :name="showCompactCompleted ? 'chevron-down' : 'chevron-right'" :size="15" /> 已完成 {{completed.length}}</button>
      <ul v-if="showCompactCompleted" class="compact-list compact-completed-list" aria-label="悬浮窗已完成任务">
        <li v-for="task in completed" :key="task.id">
          <input type="checkbox" :aria-label="'恢复：'+task.title" :disabled="locked" :checked="task.completed"
            @change="($event.target as HTMLInputElement).checked=true;mutate({type:'complete',id:task.id,completed:false})" />
          <span class="completed-title">{{task.title}}</span>
        </li>
      </ul>
      </section>
      <p v-if="issue" role="alert" class="panel-error">{{issue}} <button v-if="pending" :disabled="busy" @click="retry">重试保存</button></p>
      <div v-if="previewTask" class="title-preview-backdrop" @click.self="closeTitlePreview()">
        <section class="title-preview-dialog" role="dialog" aria-modal="true" aria-label="待办全文" @keydown="trapPreview">
          <header><strong>待办全文</strong><button type="button" aria-label="关闭全文" @click="closeTitlePreview()">关闭</button></header>
          <div ref="previewBody" tabindex="0" class="title-preview-body">{{previewTask.title}}</div>
          <footer><small>{{dateLabel(previewTask.dueDate,today)}} · {{priorityLabels[previewTask.priority??'normal']}}优先级</small><button type="button" :disabled="locked" @click="openFullTask">在完整清单打开</button></footer>
        </section>
      </div>
      <footer v-if="updateStatus?.offer && updateStatus.phase==='available'" class="footer" :inert="previewId!==null"><button @click="openUpdateSettings">新版可用</button></footer>
    </template>
    <template v-else>
    <header class="header" @pointerdown="dragHeader">
      <div class="heading"><h1>待办清单</h1><p class="day-heading">{{ dayHeading }}</p></div>
      <div class="settings">
        <button class="window-control" aria-label="缩为悬浮窗" title="缩为悬浮窗" :disabled="locked||modeBusy" @click="switchDisplay('compact')"><UiIcon name="compact" /></button>
        <button type="button" class="pin" :class="{ active: pinned }" :aria-pressed="pinned" :disabled="locked" @click="togglePin">
          <UiIcon name="pin" />
          <span class="sr-only">{{ pinned ? '已置顶' : '置顶' }}</span>
        </button>
        <button ref="menuTrigger" type="button" class="more" aria-label="更多设置" aria-haspopup="dialog" :aria-expanded="menu" :disabled="locked" @click="menu = !menu"><UiIcon name="ellipsis" /></button>
      </div>
    </header>
    <AnchoredPopover v-if="menu && menuTrigger" :anchor="menuTrigger" label="更多设置" :width="190" @dismiss="dismissMenu">
      <div class="settings-menu">
      <button type="button" :disabled="locked" @click="openSettings()">应用设置</button>
      <button type="button" :disabled="locked" @click="hasRowEdits ? notice='请先完成或取消正在编辑的事项' : (menu=false,aiPanel=true)">AI 助手</button>
      <button type="button" :disabled="locked" @click="backupAction('export')">导出备份</button>
      <button type="button" :disabled="locked" @click="backupAction('pick')">从文件恢复</button>
      <button type="button" :disabled="locked" @click="backupAction('snapshots')">本机快照</button>
      <button v-if="nativeMaterial !== 'opaque'" type="button" :aria-pressed="opaqueContent" :disabled="locked" @click="toggleOpaqueContent">{{ opaqueContent ? '使用系统材质' : '不透明内容' }}</button>
      </div>
    </AnchoredPopover>
    <nav aria-label="清单视图" class="tabs">
      <button type="button" :class="{ selected: view === 'all' }" :aria-pressed="view === 'all'" :disabled="locked" @click="view = 'all'">全部 <span>{{ allCount }}</span></button>
      <button type="button" :class="{ selected: view === 'today' }" :aria-pressed="view === 'today'" :disabled="locked" @click="view = 'today'">今天 <span>{{ todayCount }}</span></button>
    </nav>
    <div v-if="!available" class="banner" role="status">浏览器只读预览。请在桌面应用中使用本机 SQLite 清单。</div>
    <div v-else-if="loading" class="banner" role="status">正在读取本机清单…</div>
    <div v-if="issue" class="banner error" role="alert">
      <div>保存或读取失败：{{ issue }}</div>
      <button v-if="pending" type="button" :disabled="busy" @click="retry">重试保存</button>
      <button v-else-if="!loaded" type="button" :disabled="loading" @click="load">重新读取</button>
      <button v-else type="button" @click="issue = ''">关闭</button>
    </div>
    <div v-if="updateStatus?.offer && ['available','downloading','ready'].includes(updateStatus.phase)" class="banner notice" role="status">
      <span>{{updateStatus.phase==='ready'?'更新已验证':updateStatus.phase==='downloading'?'下载更新中':'发现新版本'}} {{updateStatus.offer.version}}</span><button :disabled="locked" @click="openUpdateSettings">查看更新</button>
    </div>
    <div v-if="notice" class="banner notice" role="status">
      <span>{{ notice }}</span>
      <button v-if="undo" type="button" :disabled="locked" @click="undoLast">撤销</button>
      <button v-else type="button" @click="notice = ''">关闭</button>
    </div>
    <div v-if="showSnapshots" class="dialog" aria-label="本机快照">
      <h2>本机快照（最近 7 份）</h2>
      <p v-if="snapshots.length === 0">还没有快照。</p>
      <div v-for="snapshot in snapshots" :key="snapshot.id" class="snapshot-row">
        <span>{{ snapshot.day }} · {{ snapshot.kind === 'daily' ? '每日' : '恢复前' }}</span>
        <button type="button" :disabled="locked" @click="backupAction(snapshot.id)">查看并恢复</button>
      </div>
      <button type="button" @click="showSnapshots = false">关闭</button>
    </div>
    <div v-if="restorePreview" class="dialog" aria-label="确认恢复">
      <h2>恢复 {{ restorePreview.tasks.length }} 条任务？</h2>
      <p>将替换当前 {{ tasks.length }} 条任务。恢复前会先备份现有清单；失败时保留原数据。</p>
      <div class="actions">
        <button type="button" @click="restorePreview = null">取消</button>
        <button type="button" class="primary" :disabled="busy" @click="confirmRestore">确认替换</button>
      </div>
    </div>
    <section class="new-task" aria-label="添加待办">
      <span class="plus" aria-hidden="true"><UiIcon name="plus" :size="21" /></span>
      <input ref="input" v-model="draft" aria-label="添加待办" placeholder="添加待办…" maxlength="2000" :disabled="locked"
        @keydown.enter="create" @compositionstart="composing = true" @compositionend="composing = false" />
      <DateControl :value="draftDate" :today="today" :disabled="locked" label="新任务日期" icon
        @change="draftDate = $event; customDraftDate = true" />
    </section>
    <section class="list-area" aria-label="待办任务" :aria-busy="busy">
      <ul class="task-list">
        <TaskRow v-for="task in visible" :key="task.id" :task="task" :today="today" :locked="locked"
          @editing="setRowEditing(task.id,$event)" @rename="(title, done) => mutate({ type: 'rename', id: task.id, title }, done)"
          @reschedule="postpone(task, $event)" @complete="mutate({ type: 'complete', id: task.id, completed: $event })"
          @priority="mutate({type:'setPriority',id:task.id,priority:$event})" @remove="remove(task)" />
      </ul>
      <p v-if="loaded && visible.length === 0" class="empty">{{ view === 'today' ? '今天没有未完成的待办。' : '还没有未完成的待办。' }}</p>
      <button type="button" class="completed-toggle" :aria-expanded="showCompleted" :disabled="locked" @click="showCompleted = !showCompleted">
        <UiIcon :name="showCompleted ? 'chevron-down' : 'chevron-right'" :size="16" /> 已完成 {{ completed.length }}
      </button>
      <ul v-if="showCompleted" class="task-list" aria-label="已完成任务">
        <TaskRow v-for="task in completed" :key="task.id" :task="task" :today="today" :locked="locked"
          @editing="setRowEditing(task.id,$event)" @rename="(title, done) => mutate({ type: 'rename', id: task.id, title }, done)"
          @reschedule="postpone(task, $event)" @complete="mutate({ type: 'complete', id: task.id, completed: $event })"
          @priority="mutate({type:'setPriority',id:task.id,priority:$event})" @remove="remove(task)" />
      </ul>
    </section>
    <footer :class="['footer', {'sr-only': loaded && !busy && !pending}]" role="status">{{ busy ? '正在处理…' : pending ? '等待重试' : loaded ? '本机保存 · 无需联网' : '桌面待办清单' }}</footer>
    </template>
  </main>
</template>

<style>
:root {
  color-scheme: light dark;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
  font-synthesis: none;
  -webkit-font-smoothing: antialiased;
  font-size: 14px;
  --text: #24282b;
  --muted: #424c52;
  --accent: #1d626b;
  --accent-fill: #287c82;
  --accent-text: #ffffff;
  --base: #f8f8f5;
  --glass: rgba(248, 248, 245, .78);
  --vibrant: rgba(248, 248, 245, .88);
  --mica: rgba(248, 248, 245, .91);
  --surface: #f7f8f5;
  --soft: rgba(45, 73, 79, .065);
  --field: rgba(255, 255, 255, .28);
  --segment: rgba(255, 255, 255, .72);
  --line: rgba(44, 54, 60, .15);
  --control-border: #55636b;
  --edge: rgba(255, 255, 255, .8);
  --focus: #287c82;
  --danger: #862c2b;
  --error-surface: #f9ece7;
  --hover: rgba(44, 90, 95, .07);
  color: var(--text);
  background: transparent;
}
* { box-sizing: border-box; }
html, body, #app { width: 100%; min-width: 0; height: 100%; margin: 0; background: transparent; }
button, input, textarea { font: inherit; color: inherit; }
button { border: 0; border-radius: 8px; background: transparent; cursor: pointer; }
button:disabled, input:disabled, textarea:disabled { cursor: default; opacity: .55; }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
button:not(:disabled):hover { background-color: var(--hover); }
input, textarea { min-width: 0; border: 0; border-radius: 6px; background: transparent; }
input::placeholder { color: var(--muted); }
.todo {
  display: flex; flex-direction: column; gap: 12px; height: 100vh; min-height: 0; min-width: 0;
  color: var(--text); background: var(--base); padding: 16px 16px 10px;
}
/* A real desktop material sits behind the transparent WebView. No CSS wallpaper
   or backdrop blur is used to imitate macOS on unsupported platforms. */
.todo[data-material="liquidGlass"] { background: var(--glass); }
.todo[data-material="vibrancy"] { background: var(--vibrant); }
.todo[data-material="mica"] { background: var(--mica); }
.todo[data-material="mica"] .tabs,.todo[data-material="mica"] .new-task,.todo[data-material="mica"] .pin {border-radius:7px; box-shadow:none;}
.todo[data-material="mica"] .tabs button {border-radius:5px;}

.header { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; min-height:34px; flex-shrink:0; }
.heading { min-width:0; }
h1 { margin:0; font-size:22px; font-weight:680; letter-spacing:-.03em; line-height:1.2; }
.day-heading { color:var(--muted); font-size:12px; font-weight:500; margin:5px 0 0; line-height:1.3; font-variant-numeric:tabular-nums; }
.settings { display:flex; align-items:center; gap:4px; }
.pin, .more, .window-control {
  display:grid; place-items:center; width:30px; height:32px; color:var(--muted); border-radius:10px; padding:0; position:relative;
}
.pin.active { background:var(--soft); color:var(--accent); }
.primary { color:var(--accent-text); background:var(--accent-fill); border-color:transparent; }
.primary:hover:not(:disabled) { background:var(--accent-fill); box-shadow:inset 0 0 0 1px var(--edge); }
.settings-menu { display:flex; gap:3px; flex-direction:column; }
.settings-menu button { padding:9px 10px; font-size:13px; text-align:left; }
.dialog button { background:var(--soft); border:1px solid var(--line); padding:7px; font-size:12px; }
.dialog .primary { color: var(--accent-text); background: var(--accent-fill); border-color: transparent; }
.tabs {
  display: inline-flex; align-self: flex-start; align-items: center; gap: 2px; flex-shrink: 0;
  border-radius: 17px; border: 1px solid var(--line); padding: 2px;
  background: var(--soft);
}
.tabs button { min-width: 80px; color: var(--muted); border: 1px solid transparent; border-radius: 14px; padding: 6px 10px; font-size: 13px; line-height: 1.15; white-space: nowrap; }
.tabs button.selected {
  color: var(--accent); font-weight: 670; background: var(--segment);
  border-color: transparent; box-shadow: 0 1px 2px rgba(30, 45, 60, .07);
}
.tabs span { font-variant-numeric: tabular-nums; margin-left: 2px; }
.new-task {
  display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 6px;
  min-height: 44px; padding: 6px 10px; align-items: center; flex-shrink:0;
  border-radius: 16px; background: var(--field); border: 1px solid var(--edge);
  box-shadow: inset 0 0 0 1px var(--soft);
}
.plus { color:var(--accent); display:grid; place-items:center; }
.new-task > input { height: 30px; width: 100%; padding: 5px 1px; }
.new-task .date-button { padding-inline:8px; border-radius:12px; background:var(--soft); }
.list-area { border-top:1px solid var(--line); overflow-y: auto; min-height: 0; flex: 1; scrollbar-gutter: stable; }
.task-list { padding: 0; margin: 0; list-style: none; }
.completed-toggle { display: flex; align-items: center; gap: 7px; width: 100%; padding: 12px 2px; text-align: left; color: var(--muted); font-size: 13px; font-weight: 550; }
.empty { color: var(--muted); padding: 14px 0; font-size: 13px; }
.sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; border:0; }
.footer { color: var(--muted); font-size: 11px; font-weight: 500; flex-shrink: 0; text-align: center; margin-top: auto; }
.banner { padding: 8px 9px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); color: var(--text); font-size: 12px; overflow-wrap: anywhere; }
.banner.error { color: var(--danger); background: var(--error-surface); }
.banner button { padding: 4px 8px; background: var(--soft); color: var(--accent); font-weight: 650; }
.notice { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dialog { border: 1px solid var(--line); background: var(--surface); padding: 9px; border-radius: 11px; max-height: 45vh; overflow: auto; flex-shrink: 0; }
.dialog h2 { font-size: 14px; margin: 0 0 5px; font-weight: 650; }
.dialog p { margin: 5px 0 10px; color: var(--muted); font-size: 12px; line-height: 1.6; }
.actions { display: flex; justify-content: flex-end; gap: 5px; }
.snapshot-row { display: flex; align-items: center; justify-content: space-between; gap: 5px; font-size: 12px; padding: 4px 0; }
@media (prefers-color-scheme: dark) {
  .todo[data-theme="system"] {
    --text: #edf0f1;
    --muted: #aebbc0;
    --accent: #9de5e5;
    --accent-fill: #9de5e5;
    --accent-text: #18242a;
    --base: #18242a;
    --glass: rgba(24, 36, 42, .82);
    --vibrant: rgba(24, 36, 42, .90);
    --mica: rgba(24, 36, 42, .94);
    --surface: #26353c;
    --soft: rgba(187, 219, 222, .075);
    --field: rgba(223, 244, 245, .06);
    --segment: rgba(157, 229, 229, .10);
    --line: rgba(211, 232, 234, .18);
    --control-border: #9aadb3;
    --edge: rgba(233, 248, 249, .22);
    --focus: #9de5e5;
    --danger: #ffd6cf;
    --error-surface: #422c2f;
    --hover: rgba(194, 231, 233, .08);
  }
}
.todo[data-theme="light"] { color-scheme:light; }
.todo[data-theme="dark"] {
  color-scheme:dark;
    --text: #edf0f1;
    --muted: #aebbc0;
    --accent: #9de5e5;
    --accent-fill: #9de5e5;
    --accent-text: #18242a;
    --base: #18242a;
    --glass: rgba(24, 36, 42, .82);
    --vibrant: rgba(24, 36, 42, .90);
    --mica: rgba(24, 36, 42, .94);
    --surface: #26353c;
    --soft: rgba(187, 219, 222, .075);
    --field: rgba(223, 244, 245, .06);
    --segment: rgba(157, 229, 229, .10);
    --line: rgba(211, 232, 234, .18);
    --control-border: #9aadb3;
    --edge: rgba(233, 248, 249, .22);
    --focus: #9de5e5;
    --danger: #ffd6cf;
    --error-surface: #422c2f;
    --hover: rgba(194, 231, 233, .08);
}
/* The translucent Liquid Glass layer uses stronger foregrounds to keep the
   text legible even over a high-contrast desktop behind the native material. */
.todo[data-material="liquidGlass"] { --muted:#3b444b; --accent:#18535a; }
.todo[data-material="liquidGlass"][data-theme="dark"] { --muted:#c5d1d4; --accent:#b7f2f2; }
@media (prefers-color-scheme: dark) {
  .todo[data-material="liquidGlass"][data-theme="system"] { --muted:#c5d1d4; --accent:#b7f2f2; }
}
select { min-width:0; font:inherit; color:var(--text); background:var(--surface); border:1px solid var(--line); border-radius:7px; padding:7px; }
.overlay-panel { display:flex; flex-direction:column; min-height:0; flex:1; gap:9px; }
.panel-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.panel-heading h2 { font-size:20px; margin:0; }
.panel-heading button,.panel-scroll button:not(.primary) { background:var(--soft); border:1px solid var(--line); padding:6px 9px; }
.panel-tabs { display:flex; gap:6px; flex-shrink:0; }
.panel-tabs button { flex:1; padding:8px; border:1px solid var(--line); }
.panel-tabs button[aria-pressed="true"] { background:var(--segment); color:var(--accent); font-weight:650; }
.panel-scroll { overflow:auto; min-height:0; display:flex; flex-direction:column; gap:10px; }
.panel-scroll label:not(.checklabel) { display:flex; flex-direction:column; font-size:12px; font-weight:650; gap:4px; }
.panel-scroll input:not([type=checkbox]),.panel-scroll textarea { padding:8px; border:1px solid var(--line); background:var(--field); width:100%; }
.panel-scroll h3,.panel-scroll p { margin:0; line-height:1.5; overflow-wrap:anywhere; }
.panel-scroll h3 { font-size:14px; }
.panel-scroll fieldset { margin:0; border:1px solid var(--line); border-radius:8px; display:flex; flex-direction:column; gap:6px; min-width:0; }
.panel-scroll .checklabel { display:flex; gap:7px; align-items:flex-start; font-size:13px; overflow-wrap:anywhere; }
.muted { color:var(--muted); font-size:12px; }
.panel-error { color:var(--danger); background:var(--error-surface); padding:8px; border-radius:8px; }
.wide { width:100%; padding:9px; flex-shrink:0; }
.action-preview { border:1px solid var(--line); border-radius:10px; padding:9px; display:flex; flex-direction:column; gap:8px; }
.subtask { border-top:1px solid var(--line); display:flex; flex-direction:column; gap:5px; padding-top:8px; }
.preview-list { margin:0; padding-left:18px; font-size:12px; overflow-wrap:anywhere; }
.todo[data-surface="dense"]:not([data-material="opaque"]) { background:color-mix(in srgb,var(--base) 94%,transparent); }
.todo.compact { position:relative; gap:4px; padding:8px 12px 9px; }
.compact-scroll {min-height:0;overflow:auto;flex:1;scrollbar-width:thin;}
.compact-header h1 { font-size:17px; }
.compact-header { min-height:30px; }
.compact-label { margin:0 0 2px; font-weight:600; }
.compact-list { list-style:none; padding:0; margin:0; }
.compact-list li { display:flex; gap:9px; align-items:flex-start; padding:7px 0; border-bottom:1px solid var(--line); }
.compact-list li:last-child {border-bottom:0;}
.compact-completed {border-top:1px solid var(--line);margin-top:2px;padding:7px 1px;font-size:12px;}

.compact-completed-list .completed-title {min-width:0;overflow-wrap:anywhere;text-decoration:line-through;color:var(--muted);font-size:12px;}
.compact-list input:checked {position:relative;}
.compact-list input:checked::after {content:"";position:absolute;left:3px;top:3px;width:7px;height:4px;transform:rotate(-45deg);border-left:2px solid var(--accent-text);border-bottom:2px solid var(--accent-text);}
.compact-list input { appearance:none; width:18px; height:18px; border:1.6px solid var(--control-border); border-radius:50%; margin:3px 0 0; flex-shrink:0; cursor:pointer; }
.compact-list input:checked { background:var(--accent-fill); }
.compact-title { display:block; min-width:0; overflow-wrap:anywhere; line-height:1.35; }
 .title-preview-backdrop{position:absolute;inset:0;background:color-mix(in srgb,var(--base) 80%,transparent);display:flex;align-items:stretch;padding:8px;z-index:10;}
.title-preview-dialog{display:flex;flex-direction:column;gap:5px;width:100%;min-height:0;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:8px;box-shadow:0 5px 16px rgba(0,0,0,.10);}
.title-preview-dialog header,.title-preview-dialog footer{display:flex;align-items:center;justify-content:space-between;gap:4px;flex-shrink:0;}
.title-preview-dialog header strong{font-size:14px;}
.title-preview-dialog button{background:var(--soft);padding:4px 6px;font-size:12px;white-space:nowrap;}
.title-preview-body{flex:1;min-height:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.5;padding:2px;}
.title-preview-dialog small{font-size:11px;color:var(--muted);}

.focus-heading {min-width:0;}
.focus-filter {display:flex;align-items:center;gap:4px;color:var(--text);font-size:13px;font-weight:640;padding:5px 0;white-space:nowrap;}
.compact-controls .window-control,.compact-controls .more {width:27px;height:29px;}
.compact-controls {gap:3px;}
.compact-title {flex:1;}
.compact-title small.overdue {color:var(--danger);font-weight:650;}
.todo.edge {gap:6px;}

.focus-empty {margin:3px 0;line-height:1.4;}
.focus-empty button {text-decoration:underline;}
.compact-title small { display:block; color:var(--muted); font-size:11px; margin-top:3px; }
@media (prefers-contrast: more), (prefers-reduced-transparency: reduce) {
  .todo[data-material], .todo[data-material][data-surface="dense"] { background: var(--base); }
  .tabs, .new-task, .pin { border:1px solid var(--control-border); }
  button:disabled, input:disabled, textarea:disabled { opacity: .75; }
}
@media (forced-colors: active) {
  .todo[data-material], .todo[data-material][data-surface="dense"] { background: Canvas; color: CanvasText; }
  .tabs, .new-task, .pin, .banner, .dialog { border: 1px solid CanvasText; }
  .tabs button.selected, .pin.active { border-color: Highlight; outline: 1px solid Highlight; }
}
</style>
