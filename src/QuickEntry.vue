<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { shortcutApi, type QuickEntryRequest } from "./shortcut";
import { isCompositionKey, localDay, operationId } from "./tasks";

const input=ref<HTMLInputElement|null>(null),submitButton=ref<HTMLButtonElement|null>(null);
const draft=ref(""),busy=ref(false),composing=ref(false),issue=ref(""),notice=ref("");
const pending=shallowRef<QuickEntryRequest|null>(null);
let closed=false;
const unlisteners:UnlistenFn[]=[];
function focusInput(){void nextTick(()=>pending.value?submitButton.value?.focus():input.value?.focus());}
async function close(){
  if(busy.value){notice.value="正在保存，请稍候。";return;}
  busy.value=true;
  try{
    await shortcutApi.hide();
    // An uncertain write is not a fresh request. Closing may hide it but
    // reopening retains the same operation receipt for a safe retry.
    if(!pending.value){draft.value="";issue.value="";notice.value="";}
  }catch(error){issue.value=String(error);}
  finally{busy.value=false;}
}
async function add(){
  if(busy.value||composing.value)return;
  if(!pending.value){
    const title=draft.value.trim();
    if(!title)return;
    if(Array.from(title).length>2000){issue.value="待办不能超过 2000 个字符";return;}
    pending.value={operationId:operationId(),id:operationId(),day:localDay(),title};
  }
  busy.value=true;issue.value="";notice.value="";
  try{
    await shortcutApi.submit(pending.value);
    pending.value=null;draft.value="";
    notice.value="已加入待办";
  }catch(error){issue.value="保存状态未确认；请重试原任务，不会重复加入。"+String(error);return;}
  finally{busy.value=false;}
  await close();
}
function keys(event:KeyboardEvent){
  if(isCompositionKey(event,composing.value))return;
  if(event.key==="Enter"&&event.target===input.value){event.preventDefault();if(!event.repeat)void add();}
  if(event.key==="Escape"){event.preventDefault();void close();}
}
async function connect(event:string,handler:()=>void){
  try{const unlisten=await listen(event,handler);if(closed)unlisten();else unlisteners.push(unlisten);}
  catch{/* DOM focus and the on-page close button remain available. */}
}
onMounted(()=>{
  window.addEventListener("focus",focusInput);
  void connect("quick-entry-focus",focusInput);
  void connect("quick-entry-close-requested",()=>void close());
  focusInput();
});
onBeforeUnmount(()=>{
  closed=true;window.removeEventListener("focus",focusInput);
  for(const stop of unlisteners)stop();
});
</script>
<template>
  <main class="quick" @keydown="keys">
    <header><h1>快速添加待办</h1><button type="button" :disabled="busy" aria-label="关闭快速输入" @click="close">关闭 · Esc</button></header>
    <form @submit.prevent="add">
      <label for="quick-title">今天要做什么？</label>
      <input id="quick-title" ref="input" v-model="draft" :readonly="busy||!!pending" autocomplete="off" placeholder="输入待办，按 Enter 添加" @compositionstart="composing=true" @compositionend="composing=false">
      <button ref="submitButton" type="submit" :disabled="busy||(!pending&&!draft.trim())">{{busy?"保存中…":pending?"重试原待办":"添加 · Enter"}}</button>
    </form>
    <p v-if="issue" class="error" role="alert">{{issue}}</p>
    <p v-else-if="notice" role="status">{{notice}}</p>
    <p v-else class="hint">本机保存 · 默认今天 · 无需联网</p>
  </main>
</template>
<style scoped>
.quick{background:#f2f7f7;color:#152e32;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;box-sizing:border-box;min-height:100vh;padding:15px 18px;display:grid;gap:12px;align-content:start;}
.quick header{display:flex;justify-content:space-between;align-items:center;gap:10px;}
.quick h1{margin:0;font-size:18px;font-weight:650;}
.quick form{display:grid;gap:7px;grid-template-columns:minmax(0,1fr) auto;}
.quick label{grid-column:1/-1;font-size:13px;color:#45666a;}
.quick input,.quick button{font:inherit;min-height:42px;border:1px solid #9cb8b8;border-radius:9px;box-sizing:border-box;}
.quick input{width:100%;min-width:0;padding:0 12px;background:#fff;color:inherit;font-size:16px;}
.quick button{padding:0 11px;background:#dbeeee;color:#173c3e;white-space:nowrap;}
.quick button[type=submit]{background:#14777b;color:white;border-color:#14777b;}
.quick button:disabled{opacity:.6}
.quick button:focus-visible,.quick input:focus-visible{outline:2px solid #207b82;outline-offset:2px;}
.quick p{margin:0;font-size:13px;overflow-wrap:anywhere;}
.quick .hint{color:#45666a;}
.quick .error{color:#9a2828;}
@media(prefers-color-scheme:dark){
 .quick{background:#1a282b;color:#e9f3f2;}
 .quick input{background:#273a3e;border-color:#68888a;}
 .quick button{background:#34494c;color:#e9f3f2;border-color:#68888a;}
 .quick label,.quick .hint{color:#b6cdcd;}
 .quick .error{color:#ffb4ab;}
}
</style>
