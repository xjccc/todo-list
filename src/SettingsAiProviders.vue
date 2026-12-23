<script setup lang="ts">
import {computed,onMounted,ref,watch} from "vue";
import {desktop} from "./desktop";
import {defaultAiConfig,providerPresets,scenarioDescriptions,scenarioLabels} from "./assistant";
import type {AiConfig,AiSettings,Scenario} from "./assistant";
import {operationId} from "./tasks";
const emit=defineEmits<{state:[state:{dirty:boolean;busy:boolean}]}>();
const ai=ref<AiSettings|null>(null);
const config=ref<AiConfig>(structuredClone(defaultAiConfig));
const key=ref("");
const busy=ref(false);
const adding=ref(false);
const confirmDelete=ref(false);
const scenario=ref<Scenario>("plan");
const notice=ref("");
const issue=ref("");
const dirtyConfig=computed(()=>adding.value || (ai.value!==null && JSON.stringify(config.value)!==JSON.stringify(ai.value.config)));
const dirty=computed(()=>dirtyConfig.value||!!key.value);
watch([dirty,busy],()=>emit("state",{dirty:dirty.value,busy:busy.value}),{immediate:true});
const clone=<T,>(v:T):T=>JSON.parse(JSON.stringify(v));
function sync(next:AiSettings){
  ai.value=next;config.value=clone(next.config);adding.value=false;
  key.value="";confirmDelete.value=false;
}
async function run(task:()=>Promise<void>){
  if(busy.value)return;
  busy.value=true;notice.value="";issue.value="";
  try{await task();}
  catch(error){issue.value=String(error);}
  finally{busy.value=false;}
}
function reload(){return run(async()=>sync(await desktop.aiSettings()));}
onMounted(reload);
async function refreshAfterError(preserveDraft=false){
  key.value="";
  try{
    const next=await desktop.aiSettings();
    if(preserveDraft && ai.value?.config.profileId===next.config.profileId &&
       ai.value?.config.revision===next.config.revision){
      // The rejected edit is still only a draft; update the observed credential state.
      ai.value=next;
    }else{sync(next);}
  }catch{
    // Do not leave a stale "saved" badge or an old revision actionable.
    ai.value=null;confirmDelete.value=false;adding.value=false;
  }
}
function newProfile(){
  if(!ai.value||dirty.value||busy.value)return;
  adding.value=true;confirmDelete.value=false;
  config.value={...clone(defaultAiConfig),profileId:operationId(),profileName:"新服务商",provider:"compatible",baseUrl:"",revision:ai.value.config.revision};
}
function selectPreset(event:Event){
  const index=Number((event.target as HTMLSelectElement).value);
  const p=providerPresets[index];if(!p || !adding.value)return;
  Object.assign(config.value,{profileName:p.name,provider:p.provider,baseUrl:p.baseUrl,model:""});
}
function cancelEdit(){if(ai.value)sync(ai.value);}
function switchProfile(event:Event){
  const id=(event.target as HTMLSelectElement).value;
  if(!ai.value||dirty.value)return;
  run(async()=>{sync(await desktop.switchAiProfile(id,ai.value!.config.revision));notice.value="已切换服务商，不会自动发送请求。";});
}
function saveConfig(){return run(async()=>{
  if(!ai.value)return;
  const value=clone(config.value);
  try{
    sync(adding.value?await desktop.addAiProfile(value,ai.value.config.revision):await desktop.saveAiSettings(value));
    notice.value="AI 设置已保存。没有发送请求。";
  }catch(error){await refreshAfterError(true);throw error;}
});}
function saveKey(){return run(async()=>{
  if(!ai.value||dirtyConfig.value)throw "请先保存供应商、地址和模型。";
  try{sync(await desktop.saveAiKey(key.value,ai.value.config.revision));notice.value="已保存至系统凭据库。";}
  catch(error){await refreshAfterError();throw error;}
  finally{key.value="";}
});}
function clearKey(){return run(async()=>{
  if(!ai.value||dirtyConfig.value)throw "请先保存供应商和地址。";
  try{sync(await desktop.clearAiKey(ai.value.config.revision));notice.value="此配置的已保存凭据已移除。";}
  catch(error){await refreshAfterError();throw error;}
});}
function deleteProfile(){return run(async()=>{
  if(!ai.value||dirty.value||!confirmDelete.value)return;
  try{sync(await desktop.deleteAiProfile(ai.value.config.revision));notice.value="已删除此服务商及其本机凭据。";}
  catch(error){await refreshAfterError();throw error;}
});}
</script>
<template>
<div class="ai-providers">
  <p class="muted">AI 可选。各服务商独立保存地址、模型、提示词和本机凭据；选择后不会自动联网。每次调用前仍有发送确认，调用可能产生费用。</p>
  <template v-if="ai">
    <label>当前服务商<select :value="ai.config.profileId" :disabled="busy||dirty" @change="switchProfile">
      <option v-for="item in ai.profiles" :key="item.id" :value="item.id">{{item.name}} · {{item.model||'未设置模型'}}</option>
    </select></label>
    <div class="actions"><button type="button" :disabled="busy||dirty||ai.profiles.length>=20" @click="newProfile">新增服务商</button><button type="button" :disabled="busy||dirty||ai.profiles.length<=1||ai.credentialSaved===null" @click="confirmDelete=true">删除服务商</button></div>
    <div v-if="confirmDelete" role="alert">
      <p>删除 {{ai.config.profileName}} 将移除此配置和当前地址的本机密钥，无法撤销；其他配置不受影响。</p><button @click="confirmDelete=false">取消</button><button :disabled="busy||dirty" @click="deleteProfile">确认删除服务商</button>
    </div>
    <label v-if="adding">快速选用接口<select :disabled="busy" @change="selectPreset"><option value="-1">选择可选预设</option><option v-for="(item,index) in providerPresets" :key="item.name" :value="index">{{item.name}}</option></select></label>
    <label>服务商名称<input v-model="config.profileName" maxlength="60" :disabled="busy"></label>
    <label class="checklabel"><input type="checkbox" v-model="config.enabled" :disabled="busy||adding"> 启用此服务商</label>
    <label>供应商<select v-model="config.provider" :disabled="busy"><option value="deepseek">DeepSeek 官方</option><option value="compatible">OpenAI Chat Completions 兼容接口</option></select></label>
    <label>API 基础地址<input v-model="config.baseUrl" type="url" placeholder="https://服务商地址/v1" autocomplete="off" :disabled="busy"></label>
    <label>模型名称<input v-model="config.model" placeholder="输入服务商实际模型名" autocomplete="off" :disabled="busy"></label>
    <p class="muted">选择兼容地区、账号的 API 地址和支持 Chat Completions 的模型；不自动探测或发请求。修改地址前先清除该配置原密钥，新地址需另行保存。</p>
    <h3>场景提示词</h3>
    <label>场景<select v-model="scenario" :disabled="busy"><option v-for="(label,id) in scenarioLabels" :key="id" :value="id">{{label}}</option></select></label>
    <p class="muted">{{scenarioDescriptions[scenario]}}</p>
    <textarea v-model="config.prompts[scenario]" :maxlength="1000" rows="3" aria-label="自定义场景提示词" :disabled="busy"></textarea>
    <button class="wide primary" :disabled="busy||!dirtyConfig" @click="saveConfig">{{adding?'保存新服务商（默认关闭）':'保存 AI 设置'}}</button>
    <button v-if="dirty" :disabled="busy" @click="cancelEdit">取消未保存修改</button>
    <template v-if="!adding">
      <h3>API Key · {{ ai.credentialSaved===null?'状态未知':ai.credentialSaved?'已保存':'未保存' }}</h3>
      <p class="muted">只保存在操作系统凭据库，不展示原密钥，不进入清单备份。切换服务商和地址不复用其他配置密钥。</p>
      <label>新 API Key<input v-model="key" type="password"  :disabled="busy||dirtyConfig||!ai.credentialSupported||ai.credentialSaved===null" autocomplete="new-password" spellcheck="false" placeholder="在此输入你的密钥"></label>
      <div class="actions"><button  :disabled="busy||dirtyConfig||!ai.credentialSupported||ai.credentialSaved===null||!key" @click="saveKey">安全保存</button><button :disabled="busy||dirtyConfig||!ai.credentialSaved" @click="clearKey">删除此密钥</button></div>
      <p v-if="ai.credentialSupported&&ai.credentialSaved===null" role="status">无法确认系统凭据状态，请解锁钥匙串或检查权限后重新读取；不会把未知当作未保存。</p>
      <p v-if="!ai.credentialSupported" class="muted">当前环境未提供受支持的系统凭据库，无法调用付费模型。</p>
    </template>
  </template>
  <button v-if="!ai||ai.credentialSaved===null" :disabled="busy" @click="reload">重新读取 AI 设置</button>
  <p v-if="issue" role="alert" class="panel-error">{{issue}}</p>
  <p v-if="notice" role="status" class="muted">{{notice}}</p>
</div>
</template>
