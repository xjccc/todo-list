<script setup lang="ts">
import {computed,nextTick,onMounted,ref,watch} from "vue";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";
import SmartSettings from "./SmartSettings.vue";
import { noteAiCredential } from "./useAutomationAi";
import { useSmartSettings } from "./useSmartSettings";
import {desktop} from "./desktop";
import {defaultAiConfig,providerPresets,legacyPromptLabels} from "./assistant";
import type {AiConfig,AiSettings} from "./assistant";
import {operationId} from "./tasks";
const emit=defineEmits<{state:[state:{dirty:boolean;busy:boolean}]}>();
const ai=ref<AiSettings|null>(null);
watch(ai, value => { if (value) noteAiCredential(value); });
const config=ref<AiConfig>(structuredClone(defaultAiConfig));
const key=ref("");
const modelInput=ref<HTMLInputElement>();
const busy=ref(false);
const readFailed=ref(false);
const adding=ref(false);
const confirmDelete=ref<HTMLDialogElement>();
const legacyPrompts=computed(()=>Object.entries(config.value.prompts).some(([id,text])=>id!=="smart" && text.trim()));
const notice=ref("");
const issue=ref("");
const dirtyConfig=computed(()=>adding.value || (ai.value!==null && JSON.stringify(config.value)!==JSON.stringify(ai.value.config)));
const editingKey=computed(()=>key.value.length>0);
const providerDirty=computed(()=>dirtyConfig.value||editingKey.value);
const smart=useSmartSettings(providerDirty);
const { draft: smartDraft, dirty: smartDirty } = smart;
const dirty=computed(()=>providerDirty.value || smartDirty.value);
const keyUnavailable=computed(()=>!ai.value?.credentialSupported||ai.value.credentialSaved===null);
const targetChanged=computed(()=>!adding.value && ai.value!==null && (
  config.value.provider!==ai.value.config.provider || config.value.baseUrl!==ai.value.config.baseUrl
));
const saveAsNew=computed(()=>targetChanged.value && ai.value?.credentialSaved===true);
const keyStatus=computed(()=>{
  if(!ai.value?.credentialSupported)return "不支持";
  if(ai.value.credentialSaved===null)return "状态未知";
  if(editingKey.value)return "待保存";
  if(adding.value || saveAsNew.value)return "未保存";
  return ai.value.credentialSaved?"已保存":"未保存";
});
const protocols = [
  {id:"deepseek", label:"DeepSeek 官方"},
  {id:"compatible", label:"OpenAI 兼容"},
] as const;
type Protocol=AiConfig["provider"];
type Preset=typeof providerPresets[number];
const profileOptions=computed(()=>ai.value?.profiles.map(item=>({
  value:item.id, label:item.model ? item.name+" · "+item.model : item.name,
})) ?? []);
const presetOptions=[
  {value:-1,label:"自定义地址",disabled:true},
  ...providerPresets.map((item,index)=>({value:index,label:item.name})),
];
const presetIndex=computed(()=>{
  const {provider,baseUrl}=config.value;
  const exact=providerPresets.findIndex(p=>p.provider===provider && p.baseUrl===baseUrl);
  return exact>=0 ? exact : providerPresets.findIndex(p=>p.provider===provider && !p.baseUrl);
});
// Only keep drafts for the profile being edited. API keys never enter AiConfig.
const drafts=new Map<Protocol|Preset,AiConfig>();
watch([dirty,busy],()=>emit("state",{dirty:dirty.value,busy:busy.value}),{immediate:true});
watch([config,key],()=>{
  if (!busy.value) smart.providerEdited();
},{deep:true,flush:"sync"});
const clone=<T,>(v:T):T=>JSON.parse(JSON.stringify(v));
function sync(next: AiSettings, confirmed = false) {
  if (ai.value?.config.revision !== next.config.revision) {
    smart.profileChanged(next.config.revision, confirmed);
    if (ai.value) window.dispatchEvent(new Event("smart-prefs-changed"));
  }
  drafts.clear();
  readFailed.value=false;
  ai.value=next;config.value=clone(next.config);adding.value=false;
  key.value="";confirmDelete.value?.close();
}
async function run(task:()=>Promise<void>){
  if(busy.value)return;
  busy.value=true;notice.value="";issue.value="";
  try{await task();}
  catch(error){issue.value=String(error);}
  finally{busy.value=false;}
}
function reconcile(next: AiSettings, preserveDraft: boolean) {
  if (preserveDraft && ai.value?.config.profileId === next.config.profileId &&
      ai.value.config.revision === next.config.revision) {
    ai.value = next;
    readFailed.value = false;
  } else {
    sync(next);
  }
}
function reload() {
  return run(async () => {
    const next = await desktop.aiSettings();
    const same = next.config.revision === ai.value?.config.revision;
    reconcile(next, readFailed.value && dirtyConfig.value);
    if (same && !smartDirty.value) await smart.load(next.config.revision);
  });
}
onMounted(reload);
async function refreshAfterError(preserveDraft=false){
  if (key.value) smart.providerEdited();
  key.value="";
  try{
    reconcile(await desktop.aiSettings(), preserveDraft);
    if (!providerDirty.value) smart.providerEdited();
  }catch{
    // Keep the draft and its revision for recovery, but hide stale credentials and actions.
    readFailed.value=true;
    confirmDelete.value?.close();
  }
}
function newProfile(){
  if(!ai.value||dirty.value||busy.value)return;
  drafts.clear();
  adding.value=true;notice.value="";issue.value="";
  config.value={...clone(defaultAiConfig),profileId:operationId(),profileName:"新服务商",provider:"compatible",baseUrl:"",revision:ai.value.config.revision};
}
function clearPendingKey(){
  if(editingKey.value){
    key.value="";
    notice.value="已切换接口，请重新填写密钥。";
  }
}
function serviceOrigin(address:string){
  try {
    const url=new URL(address);
    if(url.protocol==="https:" && !url.username && !url.password && !url.search && !url.hash) return url.origin;
  } catch {
    // An incomplete address has no confirmed service.
  }
  return null;
}
const ready = computed(() => !adding.value && !saveAsNew.value && config.value.enabled
  && !!config.value.model.trim() && !!serviceOrigin(config.value.baseUrl)
  && (editingKey.value || (!targetChanged.value && ai.value?.credentialSaved === true)));
const serviceAddress=computed({
  get:()=>config.value.baseUrl,
  set:(address:string)=>{
    const prior=config.value.baseUrl;
    config.value.baseUrl=address;
    notice.value=issue.value="";
    if(!editingKey.value)return;
    const origin=serviceOrigin(address);
    if(!origin || origin!==serviceOrigin(prior))clearPendingKey();
  },
});
function switchProvider(selection:Protocol|Preset){
  clearPendingKey();
  const current=config.value;
  const currentPreset=providerPresets[presetIndex.value];
  // Radios restore the last draft for a protocol, presets restore a specific service.
  drafts.set(current.provider,current);
  if(currentPreset)drafts.set(currentPreset,current);
  const previous=drafts.get(selection);
  issue.value="";
  if(previous){
    config.value=clone(previous);
    return;
  }
  const target=typeof selection==="string" ? providerPresets.find(p=>p.provider===selection) : selection;
  if(!target)return;
  config.value={
    ...clone(defaultAiConfig), profileId:current.profileId, revision:current.revision,
    slotVersion:current.slotVersion, provider:target.provider, profileName:target.name, baseUrl:target.baseUrl,
  };
}
function selectPreset(index:number){
  const p=providerPresets[index];if(!p || !adding.value)return;
  switchProvider(p);
}
function cancelEdit() {
  if (busy.value || !ai.value) return;
  sync(ai.value);
  smart.restore();
  const refresh = !!issue.value;
  issue.value = notice.value = "";
  if (refresh) void reload();
}
function switchProfile(id:string){
  const saved=ai.value?.config;
  if(!saved||dirty.value||id===saved.profileId)return;
  run(async()=>{sync(await desktop.switchAiProfile(id,saved.revision));notice.value="已切换服务商，不会自动发送请求。";});
}
async function saveProvider(initial: AiSettings) {
  const pendingKey = key.value;
  if (pendingKey) {
    if (keyUnavailable.value) throw "无法确认系统凭据状态，请重新读取设置。";
    if (!config.value.baseUrl.trim()) throw "请填写服务地址。";
    if (/\s/.test(pendingKey) || new TextEncoder().encode(pendingKey).length > 4096) throw "API Key 格式无效";
  }
  const saveConfig = dirtyConfig.value;
  const creating = adding.value || saveAsNew.value;
  const value = clone(config.value);
  if (saveAsNew.value) {
    // A locked keychain or stale profile must not silently change the destination.
    const current = await desktop.aiSettings();
    if (current.config.profileId !== initial.config.profileId || current.config.revision !== initial.config.revision
        || current.credentialSaved !== true) {
      if (key.value) smart.providerEdited();
      key.value = "";
      reconcile(current, true);
      throw "原服务商或密钥状态已变化，请核对后再保存。";
    }
    value.profileId = operationId();
    value.enabled = false;
  }
  let saved = initial;
  if (saveConfig) {
    try {
      saved = creating
        ? await desktop.addAiProfile(value, initial.config.revision)
        : await desktop.saveAiSettings(value);
    } catch (error) {
      await refreshAfterError(true);
      throw pendingKey ? String(error) + "。未写入新密钥，请重新填写。" : error;
    }
  }
  // Bind credentials and any new consent to the exact reviewed destination.
  const matches = (actual: AiConfig) => actual.profileId === value.profileId && actual.provider === value.provider
    && actual.baseUrl === value.baseUrl && actual.model === value.model && actual.enabled === value.enabled;
  if (!matches(saved.config)) {
    sync(saved);
    throw "服务商设置已变化，未写入新密钥。请重新核对。";
  }
  if (!pendingKey) {
    sync(saved, true);
    notice.value = "AI 设置已保存。没有发送请求。";
    return;
  }
  const prefix = saveConfig ? "设置已保存，" : "";
  if (!saved.credentialSupported || saved.credentialSaved === null) {
    smart.providerEdited();
    sync(saved);
    throw prefix + "未写入新密钥，请核对服务商和凭据状态。";
  }
  let next: AiSettings;
  try {
    next = await desktop.saveAiKey(pendingKey, saved.config.revision);
  } catch (error) {
    smart.providerEdited();
    sync(saved);
    await refreshAfterError();
    throw prefix + "密钥保存出错。" + String(error);
  }
  if (next.credentialSaved !== true || !matches(next.config)) {
    smart.providerEdited();
    sync(next);
    throw prefix + "无法确认新密钥是否已保存。";
  }
  sync(next, true);
  const needsModel = !next.config.model.trim();
  notice.value = needsModel ? "密钥已保存，请填写模型名称。" :
    saveConfig ? "AI 设置已保存，密钥已存入系统凭据库。" : "已保存至系统凭据库。";
  return needsModel;
}

async function saveSettings() {
  let needsModel = false;
  await run(async () => {
    if (!ai.value || !dirty.value) return;
    const policy = smart.prepare(ready.value);
    const saveProfile = providerDirty.value;
    if (saveProfile) {
      if (policy) await smart.checkRevision(policy);
      try {
        needsModel = !!(await saveProvider(ai.value));
      } catch (error) {
        if (policy) throw String(error) + " 识别设置未保存，请核对后重试。";
        throw error;
      }
    }
    if (!policy) return;
    try {
      await smart.save(policy, ai.value.config.revision);
    } catch (error) {
      if (saveProfile) throw "服务商已保存，识别设置未保存。"+String(error);
      throw error;
    }
    notice.value = "AI 设置已保存。没有发送请求。";
  });
  if (needsModel) {
    await nextTick();
    modelInput.value?.focus();
  }
}
function clearKey(){return run(async()=>{
  if(!ai.value||dirtyConfig.value)throw "请先保存供应商和地址。";
  try{
    const next=await desktop.clearAiKey(ai.value.config.revision);
    sync(next);
    if(next.credentialSaved===false)notice.value="此配置的已保存凭据已移除。";
  }
  catch(error){await refreshAfterError();throw error;}
});}
function deleteProfile(){return run(async()=>{
  if(!ai.value||dirty.value||!confirmDelete.value?.open)return;
  try{sync(await desktop.deleteAiProfile(ai.value.config.revision));notice.value="已删除此服务商及其本机凭据。";}
  catch(error){await refreshAfterError();throw error;}
});}
</script>
<template>
  <div class="ai-providers" @input="notice='';issue=''">
    <template v-if="ai && !readFailed">
      <section class="provider-section">
        <div class="section-heading">
          <h3>{{ adding ? '新增服务商' : '服务商' }}<small v-if="dirty" class="draft-flag">未保存</small></h3>
          <button v-if="!adding" class="add-profile" :disabled="busy||dirty||ai.profiles.length>=20" aria-label="新增服务商" @click="newProfile">
            <UiIcon name="plus" :size="16" />新增
          </button>
        </div>
        <div v-if="!adding" class="profile-picker">
          <UiSelect label="当前服务商" :model-value="ai.config.profileId" :options="profileOptions"
            :disabled="busy||dirty" @update:model-value="switchProfile" />
          <button class="delete-profile" type="button" aria-label="删除服务商" title="删除服务商"
            :disabled="busy||dirty||ai.profiles.length<=1||ai.credentialSaved===null" @click="confirmDelete?.showModal()">
            <UiIcon name="trash" />
          </button>
        </div>
        <p v-if="adding" class="muted">新服务商默认关闭，可同时填写密钥。</p>
        <p v-else-if="!saveAsNew && dirtyConfig && config.profileName.trim() && config.profileName.trim() !== ai.config.profileName" class="rename-note">
          保存后将「{{ ai.config.profileName }}」改名为「{{ config.profileName.trim() }}」
        </p>
        <dialog ref="confirmDelete" class="delete-confirm" aria-labelledby="delete-profile-title" aria-describedby="delete-profile-note"
          @cancel="busy && $event.preventDefault()">
          <div class="section-heading">
            <h3 id="delete-profile-title"><UiIcon name="trash" :size="20" />删除服务商？</h3>
            <button aria-label="关闭确认" :disabled="busy" @click="confirmDelete?.close()"><UiIcon name="x" :size="17" /></button>
          </div>
          <p id="delete-profile-note">将删除「{{ ai.config.profileName }}{{ ai.config.model ? ' · '+ai.config.model : '' }}」的配置和当前地址的本机密钥。此操作无法撤销，其他配置不受影响。</p>
          <div class="provider-actions">
            <button autofocus :disabled="busy" @click="confirmDelete?.close()">取消</button>
            <button class="primary" aria-label="确认删除服务商" :disabled="busy||dirty" @click="deleteProfile">确认删除</button>
          </div>
        </dialog>
      </section>

      <section class="provider-section">
        <div v-if="adding" class="provider-row">
          <span><UiIcon name="list" :size="16" />预设</span>
          <UiSelect label="快速选用接口" :model-value="presetIndex" :options="presetOptions"
            :disabled="busy" @update:model-value="selectPreset" />
        </div>
        <label class="provider-row provider-switch">
          <span>启用此服务商</span>
          <input v-if="saveAsNew" class="switch" type="checkbox" aria-label="启用此服务商" disabled>
          <input v-else class="switch" type="checkbox" v-model="config.enabled" aria-label="启用此服务商" :disabled="busy||adding">
        </label>
        <div class="protocols" role="radiogroup" aria-label="接口协议">
          <span>接口协议</span>
          <div class="provider-choices">
            <label v-for="protocol in protocols" :key="protocol.id" :class="{chosen:config.provider===protocol.id}">
              <input type="radio" :checked="config.provider===protocol.id" name="provider" :value="protocol.id"
                :disabled="busy" @change="switchProvider(protocol.id)">
              <UiIcon v-if="config.provider===protocol.id" name="check" :size="14" />{{ protocol.label }}
            </label>
          </div>
        </div>
        <label class="provider-row">
          <span>服务地址</span>
          <input v-model="serviceAddress" @input.stop type="url" aria-label="API 基础地址" placeholder="https://服务商地址/v1" autocomplete="off" :disabled="busy">
        </label>
        <label class="provider-row">
          <span>模型</span>
          <input ref="modelInput" v-model="config.model" aria-label="模型名称" placeholder="输入模型名称" autocomplete="off" :disabled="busy">
        </label>
        <label class="provider-row">
          <span>名称</span>
          <input v-model="config.profileName" aria-label="服务商名称" maxlength="60" :disabled="busy">
        </label>
        <p v-if="saveAsNew" class="muted">将保留「{{ ai.config.profileName }}」和原密钥。新服务商默认关闭，可在下方填写新密钥或稍后再填。</p>
        <p v-else class="muted">使用 Chat Completions 接口。</p>
      </section>

      <section class="provider-section credentials">
        <h3><UiIcon name="key" />API Key <span class="key-status" :class="{unavailable:keyUnavailable}">
          <UiIcon :name="!adding && !saveAsNew && !editingKey && ai.credentialSaved ? 'lock' : 'info'" :size="14" />· {{ keyStatus }}</span>
        </h3>
        <div class="key-entry">
          <input v-model="key" aria-label="新 API Key" type="password" :disabled="busy||keyUnavailable"
            autocomplete="new-password" spellcheck="false" :placeholder="!adding&&ai.credentialSaved&&!targetChanged?'留空保留原密钥':'输入 API Key'">
          <button v-if="!adding && !saveAsNew" :disabled="busy||dirty||!ai.credentialSaved" @click="clearKey"><UiIcon name="trash" :size="15" />删除此密钥</button>
        </div>
        <p class="note muted"><UiIcon name="shield-check" :size="16" />密钥仅存入系统凭据库，不进入备份。默认逐次确认发送，可能产生费用。</p>
        <p v-if="!ai.credentialSupported" class="note muted"><UiIcon name="alert" />当前系统不支持凭据库，无法保存密钥或调用 AI。</p>
        <div v-else-if="ai.credentialSaved===null" class="key-unknown" role="status">
          <h3><UiIcon name="alert" />密钥状态未知</h3>
          <p>请解锁系统凭据库或检查权限，再重新读取设置。{{ dirtyConfig ? '重新读取将放弃未保存的配置。' : '' }}</p>
          <button class="primary" :disabled="busy" @click="reload">重新读取 AI 设置</button>
        </div>
      </section>

      <section class="provider-section">
        <h3><UiIcon name="list" />AI 识别规则（可选）</h3>
        <p class="muted">每次识别都会附带这些规则。临时清单请在主界面点「AI 识别」输入。</p>
        <textarea v-model="config.prompts.smart" maxlength="1000" rows="4" aria-label="AI 识别规则"
          placeholder="例如，保留项目名和英文缩写，拆分任务时每步只写一个动作。" :disabled="busy"></textarea>
        <details v-if="legacyPrompts" class="legacy-prompts">
          <summary>查看旧版提示词（不会发送）</summary>
          <template v-for="(label,id) in legacyPromptLabels" :key="id">
            <p v-if="config.prompts[id].trim()"><strong>{{ label }}</strong>{{ config.prompts[id] }}</p>
          </template>
        </details>
      </section>
      <SmartSettings v-if="!adding" v-model="smartDraft" :settings="smart.settings.value"
        :dirty="smartDirty" :disabled="busy" :loading="smart.loading.value" :load-error="smart.loadError.value"
        :ready="ready" :provider-dirty="providerDirty" :previous-prompt="smart.previousPrompt.value"
        :provider-label="config.profileName + ' · ' + config.model" @reload="smart.load(ai.config.revision)" />
    </template>
    <p v-else-if="busy" role="status" class="muted">正在读取 AI 设置…</p>
    <template v-else>
      <p v-if="dirtyConfig" class="muted">已保留配置草稿。若服务商或版本已变更，重新读取将载入最新配置。</p>
      <button @click="reload">重新读取 AI 设置</button>
    </template>
    <Teleport defer to="#ai-actions">
      <div v-if="issue||notice" class="feedback" :class="{'panel-error':issue}">
        <p :role="issue?'alert':'status'">{{ issue||notice }}</p>
        <button aria-label="关闭提示" @click="issue='';notice=''"><UiIcon name="x" :size="15" /></button>
      </div>
      <div v-if="ai && !readFailed" class="provider-section provider-actions" :class="{adding}">
        <button class="primary" :disabled="busy||!dirty||(targetChanged && ai.credentialSaved===null)" @click="saveSettings">
          {{ adding?'保存新服务商（默认关闭）':saveAsNew?'另存为新服务商':'保存 AI 设置' }}
        </button>
        <button :disabled="busy||!dirty" @click="cancelEdit">取消未保存修改</button>
      </div>
    </Teleport>
  </div>
</template>
<style scoped>
.ai-providers {
  display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; padding: 3px 4px 6px;
  flex: none; min-width: 0; font-size: 13px;
}
.provider-section { display: grid; gap: 10px; min-width: 0; grid-template-columns: minmax(0,1fr); }
.provider-section :is(input,textarea,[role=combobox]) { scroll-margin-block: 6px; }
.provider-section + .provider-section { border-top: 1px solid var(--line); padding-top: 13px; }
.section-heading, .profile-picker, .provider-section h3, .provider-row > span, .note, .key-status, .key-entry {
  display: flex; align-items: center; gap: 8px;
}
.provider-section h3 { font-size: 15px; font-weight: 600; }
.section-heading { justify-content: space-between; }
.provider-section button:not(.primary,[aria-pressed],[role=combobox]) {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  border: 1px solid var(--outline); background: var(--subtle); min-height: 30px; border-radius: 10px;
  padding: 5px 9px; font-size: 13px;
}
.provider-section button:enabled:hover:not(.primary) { background-color: var(--hover); }
.provider-section .delete-profile:not(:disabled):hover { background: var(--error-surface); color: var(--danger); }
.provider-section input:not([type=checkbox],[type=radio]), .provider-section textarea {
  min-width: 0; width: 100%; font-size: 13px; font-weight: 450; min-height: 33px; border: 1px solid var(--line);
  background: transparent; border-radius: 9px; padding: 6px 9px;
}
.provider-section textarea { padding: 10px; line-height: 1.55; resize: vertical; }
.provider-section :is(textarea,input)::placeholder { color: var(--muted); opacity: 1; }
.profile-picker > [role=combobox] { flex: 1; min-width: 0; height: 36px; font-weight: 500; font-size: 14px; }
.profile-picker .delete-profile { flex: none; width: 36px; height: 36px; padding: 0; }
.provider-row > [role=combobox] { min-width: 0; height: 33px; }
.provider-section .note { align-items: flex-start; font-size: 13px; line-height: 1.55; }
.note span { overflow-wrap: anywhere; }
.note svg { margin-top: 1px; }
.provider-section .provider-row {
  display: grid; grid-template-columns: 60px minmax(0,1fr); align-items: center;
  gap: 8px; font-size: 13px; font-weight: 500;
}
.provider-section .provider-switch { grid-template-columns: 1fr auto; font-size: 14px; }
.provider-section .section-heading .add-profile {
  background: transparent; color: var(--focus); border: 0; padding-inline: 6px; font-weight: 550;
}
.provider-section .section-heading .add-profile:enabled:hover { background: var(--option-hover); }
.draft-flag, .rename-note { color: var(--focus); font-size: 12px; font-weight: 500; }
.rename-note { overflow-wrap: anywhere; line-height: 1.5; }
.profile-picker > [role=combobox]:disabled { opacity: 1; color: var(--text); }
.protocols { display: grid; gap: 7px; font-weight: 500; }
.provider-choices { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.provider-choices label {
  position: relative; display: flex; justify-content: center; align-items: center; gap: 4px; min-height: 35px;
  border: 1px solid var(--line); border-radius: 9px; color: var(--muted); cursor: pointer;
}
.provider-choices label:not(.chosen):hover { background: var(--option-hover); }
.provider-choices label.chosen {
  color: var(--selection-fg); background: var(--selection-bg); border-color: var(--selection-border); font-weight: 600;
}
.provider-choices label:has(input:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }
.provider-choices input { position: absolute; inset: 0; margin: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.provider-choices input:disabled { cursor: default; }
.key-status { margin-left: auto; border-radius: 15px; padding: 3px 9px; font-size: 12px; gap: 3px; color: var(--accent); background: var(--tint); }
.key-status.unavailable { color: var(--muted); background: var(--subtle); }
.key-entry { gap: 6px; }
.key-entry button:not(.primary,[aria-pressed],[role=combobox]) { flex: none; font-size: 12px; min-height: 33px; padding-inline: 6px; }
.key-unknown { padding: 12px; background: var(--subtle); border: 1px solid var(--outline); border-radius: 13px; }
.key-unknown p, .delete-confirm p { margin: 9px 0 16px; }
.key-unknown svg { color: var(--warning); }
.key-unknown button { display: block; margin-left: auto; padding: 8px 14px; }
.legacy-prompts summary { cursor: pointer; color: var(--muted); }
.legacy-prompts p { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.legacy-prompts strong { display: block; margin-top: 8px; }
.provider-actions { display: grid; grid-template-columns: 1.15fr 1fr; gap: 9px; }
.provider-actions.adding { grid-template-columns: 1fr; }
.provider-actions button { min-height: 36px; border-radius: 10px; font-weight: 550; }
.feedback {
  display: flex; gap: 5px; align-items: center; justify-content: space-between;
  border-radius: 10px; border: 1px solid var(--outline); padding: 5px 8px 5px 10px; box-shadow: var(--control-shadow);
}
.feedback:not(.panel-error) { background: var(--surface); color: var(--accent); }
.feedback p { margin: 0; max-height: 15vh; overflow: auto; padding-inline-end: 8px; overflow-wrap: anywhere; }
.feedback button { flex: none; padding: 5px; background: transparent; border: 0; }
.delete-confirm {
  width: min(310px,92%); color: var(--text); background: var(--surface);
  border-radius: 17px; border: 1px solid var(--outline); padding: 17px; box-shadow: var(--shadow);
}
.delete-confirm::backdrop { background: rgb(10 22 35 / .28); }
.delete-confirm h3 { font-size: 17px; }
.delete-confirm h3 svg { color: var(--danger); }
.delete-confirm .section-heading button { padding: 4px; background: transparent; border-color: transparent; }
.delete-confirm .provider-actions { grid-template-columns: 1fr 1fr; }
@media (max-width: 345px) {
  .provider-row > span { gap: 5px; font-size: 12px; }
}
</style>
