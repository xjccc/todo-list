<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { shortcutApi, type QuickEditRequest, type QuickEntryRequest } from "./shortcut";
import { dateLabel, isCompositionKey, localDay, operationId, validCalendarDate, type Task } from "./tasks";

const input=ref<HTMLInputElement|null>(null),submitButton=ref<HTMLButtonElement|null>(null);
const draft=ref(""),busy=ref(false),composing=ref(false),issue=ref(""),notice=ref("");
type EntryReceipt = { kind:"create"; request:QuickEntryRequest } | { kind:"edit"; request:QuickEditRequest };
const pending=shallowRef<EntryReceipt|null>(null);
const conflict=ref(false);
const matches=ref<Task[]>([]), selected=ref(0), searching=ref(false), searchIssue=ref("");
const edit=ref<{expected:Task;title:string;dueDate:string;completed:boolean;query:string}|null>(null);
const editInput=ref<HTMLInputElement|null>(null);
const editDateInput=ref<HTMLInputElement|null>(null);
const dateError="截止日期无效，请选择 0001-01-01 至 9999-12-31，或清空日期。";
const titleError="待办不能为空或超过 2000 个字符";
const showingResults=computed(()=>!edit.value&&!pending.value&&!composing.value&&matches.value.length>0);
const expanded=computed(()=>!!edit.value||showingResults.value);
let querySequence=0;
let resizeChain=Promise.resolve();
function resize(value:boolean){
  resizeChain=resizeChain.then(()=>shortcutApi.expand(value)).catch(()=>{ /* Scroll within the current window if native resize fails. */ });
}
watch(expanded,resize);
function resetSearch(){
  querySequence++;matches.value=[];selected.value=0;searching.value=false;searchIssue.value="";
}
async function search(){
  resetSearch();
  const query=draft.value.trim(), sequence=querySequence;
  if(!query||busy.value||edit.value||pending.value||composing.value||Array.from(query).length>2000)return;
  searching.value=true;
  try{
    await new Promise(resolve=>setTimeout(resolve,100));
    if(closed||sequence!==querySequence)return;
    const result=await shortcutApi.search(query);
    if(!closed&&sequence===querySequence){matches.value=result;selected.value=0;}
  }catch{
    if(!closed&&sequence===querySequence)searchIssue.value="搜索暂不可用，仍可明确选择新建。";
  }finally{
    if(!closed&&sequence===querySequence)searching.value=false;
  }
}
watch(draft,()=>void search(),{flush:"sync"});
function beginEdit(task:Task){
  if(busy.value||pending.value||composing.value)return;
  const query=draft.value.trim();
  resetSearch();
  edit.value={expected:task,title:task.title,dueDate:task.dueDate??"",completed:task.completed,query};
  conflict.value=false;issue.value="";notice.value="";
  void nextTick(()=>editInput.value?.focus());
}
function backToSearch(){
  if(busy.value||pending.value)return;
  edit.value=null;issue.value="";notice.value="";void search();focusInput();
}
function selectedTask(){return matches.value[selected.value];}
function activate(){
  if(busy.value)return;
  if(pending.value){void write();return;}
  if(searching.value||searchIssue.value||composing.value)return;
  const task=showingResults.value?selectedTask():undefined;
  if(task)beginEdit(task);else void add();
}

type QuickAppearance = {
  material: "opaque" | "liquidGlass" | "vibrancy" | "mica";
  theme: "system" | "light" | "dark";
  surface: "system" | "dense" | "opaque";
};
const fallbackAppearance: QuickAppearance = { material: "opaque", theme: "system", surface: "opaque" };
const appearance=ref<QuickAppearance>(fallbackAppearance);
let appearanceRequest=0;
let closed=false;
const unlisteners:UnlistenFn[]=[];
function focusInput(){void nextTick(()=>pending.value?submitButton.value?.focus():edit.value?editInput.value?.focus():input.value?.focus());}
async function refreshAppearance(){
  const sequence=++appearanceRequest;
  try{
    const value=await invoke<QuickAppearance>("quick_entry_appearance");
    if(closed||sequence!==appearanceRequest)return;
    const valid=["opaque","liquidGlass","vibrancy","mica"].includes(value?.material)
      && ["system","light","dark"].includes(value?.theme)
      && ["system","dense","opaque"].includes(value?.surface);
    appearance.value=valid?value:fallbackAppearance;
  }catch{
    if(!closed&&sequence===appearanceRequest)appearance.value={...appearance.value,material:"opaque",surface:"opaque"};
  }
}
function focusEntry(){focusInput();void refreshAppearance();resize(expanded.value);}
async function close(){
  if(busy.value){notice.value="正在保存，请稍候。";return;}
  busy.value=true;
  try{
    await shortcutApi.hide(pending.value!==null);
    // An uncertain write is not a fresh request. Closing may hide it but
    // reopening retains the same operation receipt for a safe retry.
    if(!pending.value){edit.value=null;resetSearch();draft.value="";issue.value="";notice.value="";}
  }catch(error){issue.value=String(error);}
  finally{busy.value=false;}
}
async function add(){
  if(busy.value||composing.value||pending.value)return;
  const title=draft.value.trim();
  if(!title)return;
  if(Array.from(title).length>2000){issue.value="待办不能超过 2000 个字符";return;}
  pending.value={kind:"create",request:{operationId:operationId(),id:operationId(),day:localDay(),title}};
  resetSearch();
  await write();
}
async function saveEdit(){
  if(busy.value||composing.value||!edit.value||conflict.value)return;
  if(pending.value){await write();return;}
  const {expected,title,dueDate,completed,query}=edit.value;
  if(!title.trim()||Array.from(title.trim()).length>2000){issue.value=titleError;return;}
  // Native date inputs can represent years beyond the SQLite contract, and
  // a partially entered date can have an empty value but badInput=true.
  const dateControl=editDateInput.value;
  if(!dateControl||!dateControl.validity.valid||dateControl.value!==dueDate
    ||(dueDate!==""&&!validCalendarDate(dueDate))){
    issue.value=dateError;
    dateControl?.focus();
    return;
  }
  pending.value={kind:"edit",request:{operationId:operationId(),day:localDay(),query,expected:{...expected},title:title.trim(),dueDate:dueDate||null,completed}};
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
      if(result==="invalidDate"||result==="invalidTitle"){
        // Only an explicit native no-write result can release this receipt.
        pending.value=null;
        issue.value=result==="invalidDate"?dateError:titleError;
        void nextTick(()=>(result==="invalidDate"?editDateInput.value:editInput.value)?.focus());
        return;
      }
      if(result!=="saved")throw Error("无法确认编辑回执");
    }
    pending.value=null;edit.value=null;draft.value="";
    notice.value=receipt.kind==="create"?"已加入待办":"已保存待办";
  }catch(error){issue.value="保存状态未确认；请重试原操作，不会重复保存。"+String(error);return;}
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
  window.addEventListener("focus",focusEntry);
  void connect("quick-entry-focus",focusEntry);
  void connect("quick-entry-appearance-changed",()=>void refreshAppearance());
  void connect("quick-entry-close-requested",()=>void close());
  focusEntry();
});
onBeforeUnmount(()=>{
  closed=true;window.removeEventListener("focus",focusEntry);
  for(const stop of unlisteners)stop();
});
</script>
<template>
  <main class="quick" :data-material="appearance.material" :data-theme="appearance.theme" :data-surface="appearance.surface" @keydown="keys">
    <form v-if="!edit" class="entry" @submit.prevent="pending?write():add()">
      <svg class="entry-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">
        <rect x="2.9" y="2.9" width="14.2" height="14.2" rx="4.2"/><path d="m6 10 2.5 2.5L14 7"/>
      </svg>
      <label class="visually-hidden" for="quick-title">今天要做什么？</label>
      <input id="quick-title" role="combobox" aria-autocomplete="list" ref="input" v-model="draft" :readonly="busy||!!pending" autocomplete="off" placeholder="快速添加待办…" :aria-expanded="showingResults" :aria-controls="showingResults?'quick-results':undefined" :aria-activedescendant="showingResults?'quick-option-'+selected:undefined" aria-describedby="quick-info" @compositionstart="composing=true;resetSearch()" @compositionend="composing=false;search()">
      <button class="submit" ref="submitButton" type="submit" :disabled="busy||(!pending&&(!draft.trim()||searching))" :aria-label="busy?'保存中…':pending?'重试原待办':'新建待办'">
        <span v-if="busy||pending" class="submit-state">{{busy?"保存中…":"重试原待办"}}</span>
        <template v-else>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 4.5v5H5m4-4-4 4 4 4"/></svg>
          <span class="action-label" aria-hidden="true">新建</span>
        </template>
      </button>
      <button class="close" type="button" :disabled="busy" aria-label="关闭快速输入" @click="close"><kbd>Esc</kbd><span class="action-label" aria-hidden="true">取消</span></button>
    </form>
    <div v-if="showingResults" class="results" id="quick-results" role="listbox" aria-label="匹配的待办">
      <button v-for="(task,index) in matches" :id="'quick-option-'+index" :key="task.id" type="button" :disabled="busy"
        :class="{active:selected===index}" role="option" :aria-selected="selected===index" @click="beginEdit(task)" class="result">
        <span class="result-title">{{task.title}}</span>
        <span class="result-meta">{{task.completed?"已完成":"待完成"}} · {{dateLabel(task.dueDate,localDay(),task.completed)}}</span>
      </button>
      <button :id="'quick-option-'+matches.length" :class="{active:selected===matches.length}" role="option" :aria-selected="selected===matches.length" type="button" :disabled="busy" class="new-result" @click="add">＋ 新建「{{draft.trim()}}」</button>
    </div>
    <form v-if="edit" class="editor" novalidate @submit.prevent="saveEdit">
      <header><span>编辑待办</span><button type="button" :disabled="busy||!!pending" @click="backToSearch">返回搜索</button></header>
      <label>标题<input ref="editInput" v-model="edit.title" :readonly="busy||!!pending||conflict" @compositionstart="composing=true" @compositionend="composing=false"></label>
      <label>截止日期<input ref="editDateInput" type="date" min="0001-01-01" max="9999-12-31" v-model="edit.dueDate" :disabled="busy||!!pending||conflict" :aria-invalid="issue===dateError" :aria-describedby="issue===dateError?'quick-info':undefined" @input="issue===dateError&&(issue='')"></label>
      <label class="completion"><input type="checkbox" v-model="edit.completed" :disabled="busy||!!pending||conflict">已完成</label>
      <button ref="submitButton" type="submit" class="submit" :disabled="busy||conflict||!edit.title.trim()">{{pending?"重试原操作":"保存修改"}}</button>
    </form>
    <p v-if="issue" id="quick-info" class="error" role="alert">{{issue}}</p>
    <p v-else-if="notice" id="quick-info" role="status">{{notice}}</p>
    <p v-else id="quick-info" class="hint"><span>{{searching?"搜索中…":searchIssue|| (edit?"仅保存后生效":showingResults?"匹配已有待办":"新建默认今天")}}</span><span v-if="showingResults">↑ ↓ 选择 · Enter 打开</span><span v-else><kbd>Enter</kbd> {{edit?"保存":"新建"}} <i aria-hidden="true">·</i> <kbd>Esc</kbd> 返回</span></p>
  </main>
</template>
<style scoped>
.quick {
  --foreground:#24282b;
  --muted:#636a72;
  --accent:#287c82;
  --focus:#215e65;
  --material-muted:#4c555b;
  --base:#f8f8f5;
  --glass:rgba(248,248,245,.82);
  --vibrant:rgba(248,248,245,.86);
  --mica:rgba(248,248,245,.92);
  --soft:rgba(36,40,43,.056);
  --line:rgba(36,40,43,.15);
  --edge:rgba(36,40,43,.21);
  --button-text:#fff;
  --button-fill:#246e73;
  --error:#8b2424;
  --error-surface:#fcece8;
  color:var(--foreground);
  color-scheme:light;
  background:var(--base);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Segoe UI","Microsoft YaHei",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
  box-sizing:border-box;
  height:100vh;min-width:0;overflow:auto;
  border:1px solid var(--edge);border-radius:14px;
  display:flex;flex-direction:column;justify-content:center;gap:10px;padding:11px 12px 9px;
}
/* Native material is applied below the transparent WebView. The tint retains
   readable controls over varied desktops rather than simulating the OS blur. */
.quick[data-material="liquidGlass"][data-surface="system"] {background:var(--glass);--muted:var(--material-muted);}
.quick[data-material="vibrancy"][data-surface="system"] {background:var(--vibrant);--muted:var(--material-muted);}
.quick[data-material="mica"][data-surface="system"] {background:var(--mica);--muted:var(--material-muted);}
.quick[data-material]:not([data-material="opaque"])[data-surface="dense"] {background:color-mix(in srgb,var(--base) 97%,transparent);}
.quick:has(.results),.quick:has(.editor){justify-content:flex-start;}
.quick .results {display:flex;flex-direction:column;gap:4px;overflow:auto;min-height:0;flex:1;}
.quick .result {justify-content:space-between;min-height:38px;gap:8px;text-align:left;border-color:var(--line);}
.quick .result-title,.quick .new-result {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.quick .result-title{flex:1;min-width:0}
.quick .result-meta{color:var(--muted);font-size:11px;flex-shrink:0;}
.quick .result.active,.quick .new-result.active{background:var(--soft);border-color:var(--focus);}
.quick .new-result{display:block;text-align:left;color:var(--accent);}
.quick .editor{display:grid;gap:8px;min-width:0;}
.quick .editor header{display:flex;align-items:center;justify-content:space-between;font-size:14px}
.quick .editor label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted);}
.quick .editor input{border-color:var(--line);}
.quick .editor .completion{flex-direction:row;align-items:center;gap:8px;min-height:38px;cursor:pointer;}
/* A checkbox is a fixed-size native control, not a shrinkable text field. */
.quick .editor .completion input[type="checkbox"]{
  appearance:auto;flex:0 0 24px;width:24px;min-width:24px;height:24px;min-height:24px;
  padding:0;margin:0;accent-color:var(--accent);cursor:pointer;
}
.quick .editor .completion input[type="checkbox"]:disabled{cursor:default;}
.quick .entry {display:flex;align-items:center;gap:9px;min-width:0;flex-shrink:0;}
.quick .entry-icon {flex:0 0 20px;color:var(--accent);margin-left:3px;}
.quick input,.quick button {box-sizing:border-box;font:inherit;min-height:34px;border-radius:8px;}
.quick input {flex:1;min-width:0;width:100%;padding:4px 5px;background:transparent;border:1px solid transparent;color:var(--foreground);font-size:17px;line-height:1.25;}
.quick input::placeholder{color:var(--muted);}
.quick button {flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:0 10px;white-space:nowrap;border:1px solid transparent;background:transparent;color:var(--foreground);font-size:13px;}
.quick .submit {background:var(--button-fill);color:var(--button-text);font-weight:600;}
.quick .close:hover:not(:disabled) {background:var(--soft);}
.quick .submit:hover:not(:disabled){filter:brightness(.94);}
.quick button:disabled{opacity:.55;cursor:default;}
.quick input:focus-visible,.quick button:focus-visible {outline:2px solid var(--focus);outline-offset:2px;}
.quick p {margin:0;font-size:12px;line-height:1.45;overflow-wrap:anywhere;min-height:0;}
.quick .hint{display:flex;justify-content:space-between;gap:6px;padding:0 3px;color:var(--muted);font-size:11px;}
.quick kbd {font:inherit;font-weight:600;}
.quick .hint i{font-style:normal;padding:0 2px;}
.quick .error{color:var(--error);background:var(--error-surface);border:1px solid var(--line);border-radius:8px;padding:5px 8px;overflow:auto;min-height:23px;}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;}
.quick[data-theme="dark"] {
  color-scheme:dark;
  --foreground:#edf0f1;--muted:#aebbc0;--accent:#9de5e5;--focus:#9de5e5;--material-muted:#aebbc0;--base:#18242a;
  --glass:rgba(24,36,42,.84);--vibrant:rgba(24,36,42,.88);--mica:rgba(24,36,42,.92);
  --soft:rgba(237,240,241,.08);--line:rgba(237,240,241,.16);--edge:rgba(237,240,241,.28);
  --button-fill:#9de5e5;--button-text:#17282a;--error:#ffd3cd;--error-surface:#433036;
}
@media(prefers-color-scheme:dark){
  .quick[data-theme="system"] {
    color-scheme:dark;
    --foreground:#edf0f1;--muted:#aebbc0;--accent:#9de5e5;--focus:#9de5e5;--material-muted:#aebbc0;--base:#18242a;
    --glass:rgba(24,36,42,.84);--vibrant:rgba(24,36,42,.88);--mica:rgba(24,36,42,.92);
    --soft:rgba(237,240,241,.08);--line:rgba(237,240,241,.16);--edge:rgba(237,240,241,.28);
    --button-fill:#9de5e5;--button-text:#17282a;--error:#ffd3cd;--error-surface:#433036;
  }
}
@media(max-width:400px){
  .quick {gap:8px;padding:10px 9px 8px;}
  .quick .entry{gap:7px;}
  .quick input{font-size:16px;}
  .quick button{padding:0 7px;}
  .quick .action-label{display:none;}
  .quick .submit .action-label{display:inline;}
  .quick .submit svg{display:none;}
  .quick .submit-state{font-size:12px;}
}
@media(prefers-contrast:more),(prefers-reduced-transparency:reduce){
  .quick[data-material][data-surface]{background:var(--base);}
}
@media(forced-colors:active){
  .quick[data-material][data-surface]{background:Canvas;color:CanvasText;border-color:CanvasText;}
  .quick input,.quick button,.quick .error{border-color:CanvasText}
  .quick button:focus-visible,.quick input:focus-visible{outline-color:Highlight;}
}
</style>
