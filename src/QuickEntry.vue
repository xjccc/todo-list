<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { shortcutApi, type QuickEditRequest, type QuickEntryRequest } from "./shortcut";
import { getBatchPaste, parseEntry } from "./quickDeadline";
import BatchPreview from "./BatchPreview.vue";
import { advanceTime, isCompositionKey, localDay, localTime, operationId, shortDateLabel, validCalendarDate, validDeadline, type NewTask, type Task } from "./tasks";
import UiIcon from "./UiIcon.vue";

const { scrolling, onScroll } = useScrollActivity();
const input=ref<HTMLInputElement|null>(null),submitButton=ref<HTMLButtonElement|null>(null);
const draft=ref(""),busy=ref(false),composing=ref(false),issue=ref(""),notice=ref("");
type EntryReceipt = { kind:"create"; request:QuickEntryRequest; keepDraft: boolean } | { kind:"edit"; request:QuickEditRequest };
const pending=shallowRef<EntryReceipt|null>(null);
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
const clock = shallowRef(new Date());
const today = computed(() => localDay(clock.value));
const now = computed(() => localTime(clock.value));
const creating = computed(() => !edit.value && !pending.value && !!draft.value.trim());
const keepOriginal = ref(false);
const detected = computed(() => keepOriginal.value || composing.value ? null : parseEntry(draft.value, clock.value));
const newTitle = computed(() => detected.value?.title ?? draft.value.trim());
const manual = ref<{dueDate:string;dueTime:string} | null>(null);
const deadlineFields = computed(() => edit.value ?? manual.value);
const newDeadline = computed(() => {
  if (manual.value) return manual.value;
  return {
    dueDate: detected.value?.dueDate ?? today.value,
    dueTime: detected.value?.dueTime ?? "",
  };
});
const remindBefore = computed(() => newDeadline.value.dueTime ? detected.value?.remindBefore : undefined);
const alarm = computed(() => {
  const { dueDate, dueTime } = newDeadline.value;
  if (!remindBefore.value || !dueTime || !validDeadline(dueDate, dueTime)) return "";
  const stamp = advanceTime(dueDate, dueTime, remindBefore.value);
  return stamp.startsWith(today.value) ? stamp.slice(11) : stamp;
});
function setDeadline() {
  selected.value = matches.value.length;
  manual.value = { ...newDeadline.value };
  void nextTick(() => editTimeInput.value?.focus());
}
function cancelDetection() {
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
const expandedHeight = computed(() => {
  if (batchText.value) return 366;
  if (edit.value) {
    const editorHeight = stacked.value ? 202 : 218;
    return issue.value ? editorHeight + 90 : editorHeight;
  }
  if (!creating.value) return null;
  // Keep the input and deadline in view while long lists scroll below.
  const fields = manual.value ? (stacked.value ? 48 : 52) : 0;
  const results = showingResults.value ? 51 * (matches.value.length + 1) : 0;
  const reminder = remindBefore.value && stacked.value ? 34 : 0;
  return (stacked.value ? 112 : 134) + fields + results + reminder + (issue.value || searchIssue.value ? 72 : notice.value ? 40 : 0);
});
function updateWidth() { stacked.value = narrow.matches; }
let querySequence=0;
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
  const query=draft.value.trim(), sequence=querySequence;
  if(!query||batchText.value||busy.value||edit.value||pending.value||composing.value||Array.from(query).length>2000)return;
  searching.value=true;
  try{
    await new Promise(resolve=>setTimeout(resolve,100));
    if(closed||sequence!==querySequence)return;
    const result=await shortcutApi.search(query);
    if(!closed&&sequence===querySequence){matches.value=result;selected.value=manual.value ? result.length : 0;}
  }catch{
    if(!closed&&sequence===querySequence)searchIssue.value="搜索暂不可用，仍可明确选择新建。";
  }finally{
    if(!closed&&sequence===querySequence)searching.value=false;
  }
}
watch(draft, value => {
  keepOriginal.value = false;
  notice.value = "";
  if (!value.trim()) {
    manual.value = null;
    if (issue.value === dateError || issue.value === timeError) issue.value = "";
  }
  void search();
}, {flush:"sync"});
function beginEdit(task:Task){
  if(busy.value||pending.value||composing.value)return;
  const query=draft.value.trim();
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
  if(pending.value){void write();return;}
  if(searching.value||searchIssue.value||composing.value)return;
  const task=selectedTask.value;
  if(task)beginEdit(task);else void add();
}

type QuickAppearance = {
  material: "opaque" | "liquidGlass" | "vibrancy" | "mica";
  theme: "system" | "light" | "dark";
  surface: "system" | "dense" | "opaque";
  remindersEnabled?: boolean;
};
const fallbackAppearance: QuickAppearance = { material: "opaque", theme: "system", surface: "opaque" };
const appearance=ref<QuickAppearance>(fallbackAppearance);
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
function focusEntry(){focusInput();void refreshAppearance();resize(expandedHeight.value);}
async function close(){
  if(busy.value){notice.value="正在保存，请稍候。";return;}
  busy.value=true;
  try{
    await shortcutApi.hide(pending.value!==null);
    // An uncertain write is not a fresh request. Closing may hide it but
    // reopening retains the same operation receipt for a safe retry.
    if(!pending.value){batchText.value="";edit.value=null;resetSearch();draft.value="";issue.value="";notice.value="";}
  }catch(error){issue.value=String(error);}
  finally{busy.value=false;}
}
function paste(event: ClipboardEvent) {
  const text = getBatchPaste(event);
  if (!text || busy.value || pending.value || composing.value) return;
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
function addBatch(items: NewTask[]) {
  return submitNew({ operationId: operationId(), day: localDay(), items });
}
async function add(){
  if(busy.value||composing.value||pending.value||batchText.value)return;
  clock.value = new Date();
  const title=newTitle.value;
  if(!title)return;
  if(Array.from(title).length>2000){issue.value="待办不能超过 2000 个字符";return;}
  const { dueDate, dueTime } = newDeadline.value;
  if (manual.value && !validateFields(dueDate, dueTime)) return;
  const item = { id: operationId(), title, dueDate, dueTime: dueTime || null };
  if (remindBefore.value) return addBatch([{ ...item, schedule: { remindBefore: remindBefore.value } }]);
  await submitNew({ operationId: operationId(), day: today.value, ...item });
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
    batchText.value = "";
    pending.value = null;
    if (receipt.kind === "create" && receipt.keepDraft) {
      // A separate batch import must not consume a partially written single task.
      notice.value = "批量待办已保存，原草稿已保留。";
      void nextTick(() => { void search(); focusInput(); });
      return;
    }
    edit.value=null;draft.value="";
    notice.value=receipt.kind==="create"?"已加入待办":"已保存待办";
  }catch(error){
    const message = String(error);
    if (receipt.kind === "create" && "items" in receipt.request && message.startsWith("BATCH_REJECTED:")) {
      pending.value = null;
      issue.value = message.slice("BATCH_REJECTED:".length).trim();
    } else {
      // The immutable pending request is now the only valid retry, even after hiding this window.
      issue.value = "保存状态未确认；请重试原操作，不会重复保存。" + message;
    }
    return;
  }
  finally{busy.value=false;}
  await close();
}
function keys(event:KeyboardEvent){
  if(isCompositionKey(event,composing.value))return;
  if(event.key==="Enter"&&event.repeat){event.preventDefault();return;}
  if(event.key==="Escape"){
    event.preventDefault();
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
    event.preventDefault();if(!event.repeat)activate();
  }
}
async function connect(event:string,handler:()=>void){
  try{const unlisten=await listen(event,handler);if(closed)unlisten();else unlisteners.push(unlisten);}
  catch{/* DOM focus and the on-page close button remain available. */}
}
onMounted(()=>{
  narrow.addEventListener("change",updateWidth);
  window.addEventListener("focus",focusEntry);
  void connect("quick-entry-focus",focusEntry);
  void connect("quick-entry-appearance-changed",()=>void refreshAppearance());
  void connect("quick-entry-close-requested",()=>void close());
  focusEntry();
});
onBeforeUnmount(()=>{
  narrow.removeEventListener("change",updateWidth);
  closed=true;window.removeEventListener("focus",focusEntry);
  for(const stop of unlisteners)stop();
});
</script>
<template>
  <main class="quick" :class="{ matching: showingResults }" :data-material="appearance.material"
    :data-theme="appearance.theme" :data-surface="appearance.surface" @keydown="keys">
    <BatchPreview v-if="batchText" :text="batchText" :pending="!!pending" :busy="busy" :error="issue"
      @cancel="cancelBatch" @confirm="addBatch" />
    <form v-if="!edit" id="quick-create" class="entry" novalidate @submit.prevent="searchIssue?add():activate()">
      <span class="entry-icon"><UiIcon name="check" :size="22" /></span>
      <input id="quick-title" ref="input" v-model="draft" class="title-input" role="combobox" aria-label="今天要做什么？"
        :readonly="busy||!!pending" autocomplete="off" placeholder="快速添加待办…" aria-autocomplete="list"
        :aria-busy="searching" :aria-expanded="showingResults" :aria-controls="showingResults?'quick-results':undefined"
        :aria-activedescendant="showingResults?'quick-option-'+selected:undefined" aria-describedby="quick-info"
        @paste="paste" @compositionstart="composing=true;resetSearch()" @compositionend="composing=false;search()" />
      <div class="hint">
        <template v-if="showingResults">
          <span class="directions"><kbd>↑↓</kbd><span>选择</span></span>
          <button type="submit" :disabled="busy" :aria-label="selectedTask?'编辑待办':'新建待办'">
            <kbd>Enter</kbd>{{ selectedTask ? '编辑' : '新建' }}
          </button>
        </template>
        <button v-else ref="submitButton" type="submit" class="submit" :class="{ retry: pending }"
          :disabled="busy||composing||(!pending&&(!draft.trim()||searching))"
          :aria-label="busy?'保存中…':pending?'重试原待办':'新建待办'">
          <template v-if="busy||pending">{{busy?"保存中…":"重试原待办"}}</template>
          <template v-else><kbd v-if="!searchIssue">Enter</kbd>新建</template>
        </button>
        <button class="close" type="button" :disabled="busy" aria-label="关闭快速输入" @click="close">
          <kbd>Esc</kbd><span>关闭</span>
        </button>
      </div>
    </form>
    <div v-if="creating" class="schedule">
      <button v-if="!manual" type="button" :class="{ detected }" @click="setDeadline">
        <UiIcon name="clock" :size="16" />
        {{ detected ? shortDateLabel(newDeadline.dueDate, today, true, newDeadline.dueTime) : '设置时间' }}
      </button>
      <span v-else>新建待办 · 截止时间</span>
      <span v-if="alarm" class="early">{{ alarm }} 提醒{{ appearance.remindersEnabled===false ? '（已关闭）' : '' }}</span>
      <button v-if="detected || manual" type="button" class="cancel" @click="cancelDetection">
        {{ detected ? '保留原文' : '取消设置' }}
      </button>
    </div>
    <form v-if="edit" id="quick-editor" class="editor" aria-label="编辑待办" novalidate @submit.prevent="saveEdit">
      <div class="editor-title">
        <span class="entry-icon"><UiIcon name="check" :size="22" /></span>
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
    <div v-if="showingResults" id="quick-results" class="results inset-scroll" :class="{ scrolling }" @scroll="onScroll" role="listbox" aria-label="匹配的待办">
      <button :id="'quick-option-'+matches.length" class="new-result" type="button" role="option" tabindex="-1"
        aria-label="新建待办" :aria-description="newTitle" :aria-selected="selected===matches.length"
        :disabled="busy" @click="add">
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
    <p v-else id="quick-info" class="sr-only" role="status">
      {{searching?"搜索中…":edit?"仅保存后生效":showingResults?"上下键选择，Enter 打开所选项":"新建默认今天"}}
    </p>
    <div v-if="edit" class="edit-actions">
      <button type="button" :class="{ retry: conflict }" :disabled="busy||!!pending" @click="backToSearch">返回搜索</button>
      <button ref="submitButton" type="submit" form="quick-editor" class="submit primary" :disabled="busy||conflict||!edit.title.trim()">
        {{busy?"保存中…":pending?"重试原操作":"保存修改"}}
      </button>
    </div>
  </main>
</template>
<style scoped>
.quick {
  display:flex;
  flex-direction:column;
  justify-content:safe center;
  gap:14px;
  height:100vh;
  min-width:0;
  overflow:auto;
  padding:18px 20px;
  border:1px solid var(--outline);
  border-radius:22px;
  background:var(--base);
  color:var(--text);
}
.quick[data-material="liquidGlass"][data-surface="system"] { background:var(--glass); }
.quick[data-material="vibrancy"][data-surface="system"] { background:var(--vibrant); }
.quick[data-material="mica"][data-surface="system"] { background:var(--mica); }
.quick[data-material="mica"] { border-radius:14px; }
.quick:not([data-material="opaque"])[data-surface="dense"] { background:color-mix(in srgb,var(--base) 97%,transparent); }
.quick.matching { justify-content:flex-start; }
.entry,.editor-title,.editor,.completion,.hint,.directions,.hint button {
  display:flex;
  align-items:center;
  min-width:0;
}
.entry,.editor-title,.editor { gap:14px; flex-shrink:0; }
.entry-icon,.indicator {
  display:grid;
  flex-shrink:0;
  place-items:center;
  width:30px;
  height:30px;
  border:1px solid var(--outline);
  border-radius:8px;
  color:var(--muted);
  background:var(--field);
}
.entry-icon svg { stroke-width:2.5; }
.title-input {
  flex:1;
  min-width:0;
  padding:4px 2px;
  font-size:18px;
  line-height:1.45;
  caret-color:var(--accent);
}
.hint { flex-shrink:0; gap:8px; font-size:14px; color:var(--muted); }
.hint button,.directions { padding:5px 4px; gap:6px; white-space:nowrap; }
.hint .submit:enabled { color:var(--accent); font-weight:550; }
.hint .submit:enabled kbd { background:var(--tint); }
.hint .submit:disabled { opacity:1; }
.hint .submit:disabled kbd { color:var(--muted); }
.hint kbd {
  padding:3px 6px;
  border:1px solid var(--soft);
  border-radius:7px;
  background:var(--soft);
  color:var(--text);
  font-family:inherit;
  font-size:13px;
  font-weight:500;
  line-height:1.25;
}
.hint .retry,.edit-actions .retry {
  background:var(--tint);
  border:1px solid var(--tint-line);
  color:var(--accent);
  font-weight:600;
  padding:7px 10px;
}
/* The title has no separate field frame in the floating input bar. */
@supports selector(:has(*)) {
  .quick:has(.entry input:focus-visible) { outline:2px solid var(--focus); outline-offset:-2px; }
  .entry input:focus-visible { outline:none; }
}

.schedule,.schedule button { display:flex; align-items:center; gap:6px; }
.schedule { flex-wrap:wrap; flex-shrink:0; color:var(--muted); font-size:13px; }
.schedule button { min-height:30px; padding:3px 9px; border-radius:9px; border:1px solid transparent; }
.schedule button:hover { background:var(--option-hover); color:var(--accent); }
.schedule button.detected { background:var(--selection-bg); color:var(--selection-fg); border-color:var(--selection-border); }
.schedule .cancel { margin-left:auto; }
.schedule .early { font-size:12px; color:var(--focus); }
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
  font-size:15px;
  line-height:1.4;
  text-align:left;
  border:1px solid transparent;
  border-radius:10px;
}
.results button:focus-visible { outline-offset:-2px; }
.result-title { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.indicator { width:21px; height:21px; border:1.5px solid var(--control-border); border-radius:5px; background:transparent; }
.completed .indicator { color:var(--accent-text); background:var(--accent-fill); border-color:var(--accent-fill); }
.result-state,.result-date { color:var(--muted); font-size:13px; white-space:nowrap; }
.result-state { padding:2px 8px; border-radius:20px; }
.result-date { min-width:5em; text-align:right; font-variant-numeric:tabular-nums; }
.new-result { font-weight:500; }
.results button[aria-selected="false"]:hover:enabled { background:var(--option-hover); }
.new-result[aria-selected="false"] .ui-icon { color:var(--focus); }
.results button[aria-selected="true"] {
  color:var(--selection-fg);
  background:var(--selection-bg);
  border-color:var(--selection-border);
  font-weight:550;
}
.result[aria-selected="true"] .indicator { border-color:light-dark(#3768a5,#acd3ff); }
.completed[aria-selected="true"] .indicator { color:var(--selection-bg); background:var(--selection-fg); }
.result:is(:hover,[aria-selected="true"]) :is(.result-state,.result-date) { color:inherit; }
.result[aria-selected="true"] .result-state { background:light-dark(#c6defd,#223e60); }
.edit-actions button:hover:not(:disabled,.primary) { box-shadow:inset 0 0 0 1px var(--tint-line); }
.editor { flex-wrap:wrap; gap:10px; }
.editor-title { flex:1; }
.deadline { display:grid; grid-template-columns:1.1fr 1fr; width:100%; gap:10px; }
.date-field {
  display:grid;
  min-width:0;
  min-height:38px;
  background:var(--soft);
  border:1px solid var(--line);
  border-radius:13px;
  font-size:14px;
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
.completion { gap:8px; min-height:38px; font-size:15px; cursor:pointer; }
.completion input { width:24px; height:24px; border-radius:6px; }
.edit-actions {
  display:grid;
  grid-template-columns:1fr 1fr;
  gap:12px;
  padding:18px 6px 0;
  border-top:1px solid var(--line);
}
.edit-actions button { min-height:43px; font-size:16px; border-radius:13px; }
.edit-actions button:not(.primary,.retry) { border:1px solid var(--outline); background:var(--soft); }
.quick p { margin:0; overflow-wrap:anywhere; font-size:13px; line-height:1.5; }
.error { display:flex; gap:7px; min-height:32px; overflow:auto; border-radius:10px; padding:6px 8px; color:var(--danger); background:var(--error-surface); }
.error.warning { color:var(--warning); background:var(--warning-surface); }
.error span { min-width:0; }

@media(max-width:480px) {
  .quick { border-radius:17px; padding:12px; gap:10px; }
  .entry,.editor-title,.hint,.hint button,.directions { gap:5px; }
  .entry-icon { width:26px; height:26px; }
  .title-input { font-size:16px; }
  .hint,.hint kbd { font-size:12px; }
  .hint button,.directions { padding:5px 1px; }
  .hint kbd { padding:3px 4px; }
  .hint .retry { padding:6px 5px; }
  .close span,.directions span { display:none; }
  .results button { gap:8px; font-size:14px; padding-inline:6px; }
  .result-state { font-size:12px; padding-inline:5px; }
  .result-date { min-width:0; font-size:12px; }
  .deadline { gap:6px; }
  .date-field { font-size:13px; }
  .date-field input,.date-caption { padding-inline:5px; }
  .time-field .date-caption { gap:4px; }
  .edit-actions { gap:9px; padding:12px 0 0; }
  .edit-actions button { font-size:14px; }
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
  .quick:has(.entry input:focus-visible),.quick input:focus-visible,.quick button:focus-visible { outline-color:Highlight; }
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
