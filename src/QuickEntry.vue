<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { shortcutApi, type QuickEntryRequest } from "./shortcut";
import { isCompositionKey, localDay, operationId } from "./tasks";

const input=ref<HTMLInputElement|null>(null),submitButton=ref<HTMLButtonElement|null>(null);
const draft=ref(""),busy=ref(false),composing=ref(false),issue=ref(""),notice=ref("");
const pending=shallowRef<QuickEntryRequest|null>(null);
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
function focusInput(){void nextTick(()=>pending.value?submitButton.value?.focus():input.value?.focus());}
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
function focusEntry(){focusInput();void refreshAppearance();}
async function close(){
  if(busy.value){notice.value="正在保存，请稍候。";return;}
  busy.value=true;
  try{
    await shortcutApi.hide(pending.value!==null);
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
    <form class="entry" @submit.prevent="add">
      <svg class="entry-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">
        <rect x="2.9" y="2.9" width="14.2" height="14.2" rx="4.2"/><path d="m6 10 2.5 2.5L14 7"/>
      </svg>
      <label class="visually-hidden" for="quick-title">今天要做什么？</label>
      <input id="quick-title" ref="input" v-model="draft" :readonly="busy||!!pending" autocomplete="off" placeholder="快速添加待办…" aria-describedby="quick-info" @compositionstart="composing=true" @compositionend="composing=false">
      <button class="submit" ref="submitButton" type="submit" :disabled="busy||(!pending&&!draft.trim())" :aria-label="busy?'保存中…':pending?'重试原待办':'添加 · Enter'">
        <span v-if="busy||pending" class="submit-state">{{busy?"保存中…":"重试原待办"}}</span>
        <template v-else>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 4.5v5H5m4-4-4 4 4 4"/></svg>
          <span class="action-label" aria-hidden="true">添加</span>
        </template>
      </button>
      <button class="close" type="button" :disabled="busy" aria-label="关闭快速输入" @click="close"><kbd>Esc</kbd><span class="action-label" aria-hidden="true">取消</span></button>
    </form>
    <p v-if="issue" id="quick-info" class="error" role="alert">{{issue}}</p>
    <p v-else-if="notice" id="quick-info" role="status">{{notice}}</p>
    <p v-else id="quick-info" class="hint"><span>默认今天</span><span><kbd>Enter</kbd> 添加 <i aria-hidden="true">·</i> <kbd>Esc</kbd> 取消</span></p>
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
  height:100vh;min-width:0;
  border:1px solid var(--edge);border-radius:14px;
  display:flex;flex-direction:column;justify-content:center;gap:10px;padding:11px 12px 9px;
}
/* Native material is applied below the transparent WebView. The tint retains
   readable controls over varied desktops rather than simulating the OS blur. */
.quick[data-material="liquidGlass"][data-surface="system"] {background:var(--glass);--muted:var(--material-muted);}
.quick[data-material="vibrancy"][data-surface="system"] {background:var(--vibrant);--muted:var(--material-muted);}
.quick[data-material="mica"][data-surface="system"] {background:var(--mica);--muted:var(--material-muted);}
.quick[data-material]:not([data-material="opaque"])[data-surface="dense"] {background:color-mix(in srgb,var(--base) 97%,transparent);}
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
