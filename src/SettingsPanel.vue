<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import UpdatePanel from "./UpdatePanel.vue";
import type { UpdateStatus } from "./update";
import { desktop } from "./desktop";
import type { PreferencesState } from "./preferences";
import type { AiConfig, AiSettings, Scenario } from "./assistant";
import { defaultAiConfig, scenarioLabels, scenarioDescriptions } from "./assistant";

const props = defineProps<{ preferences: PreferencesState; updateStatus: UpdateStatus|null; installationBlocked:boolean; initialTab?:"display"|"about" }>();
const emit = defineEmits<{ close: []; saved: [preferences: PreferencesState]; update: [status:UpdateStatus] }>();
const display = ref({...props.preferences.display});
const launch = ref(props.preferences.launchAtLogin);
const tab = ref<"display"|"ai"|"about">(props.initialTab??"display");
const busy=ref(false);
const issue=ref("");
const notice=ref("");
const ai=ref<AiSettings|null>(null);
const config=ref<AiConfig>(structuredClone(defaultAiConfig));
const key=ref("");
const promptScenario=ref<Scenario>("plan");
const dirtySettings=computed(()=>JSON.stringify(display.value)!==JSON.stringify(props.preferences.display)
  ||launch.value!==props.preferences.launchAtLogin
  ||!!key.value
  ||(ai.value!==null&&JSON.stringify(config.value)!==JSON.stringify(ai.value.config)));
onMounted(async()=> {
  try { ai.value=await desktop.aiSettings(); config.value=JSON.parse(JSON.stringify(ai.value.config)); }
  catch { issue.value="无法读取 AI 设置；本地待办不受影响。"; }
});
async function run(task:()=>Promise<void>) {
  if(busy.value)return;
  busy.value=true;issue.value="";notice.value="";
  try { await task(); } catch(error) { issue.value=String(error); }
  finally { busy.value=false; }
}
function providerChanged() {
  config.value.baseUrl=config.value.provider==="deepseek"?"https://api.deepseek.com":"";
  config.value.model="";
}
function saveDisplay(){return run(async()=>{emit("saved",await desktop.savePreferences({...display.value},launch.value));emit("close");});}
function saveAI(){return run(async()=>{ai.value=await desktop.saveAiSettings(JSON.parse(JSON.stringify(config.value)));config.value=JSON.parse(JSON.stringify(ai.value.config));notice.value="AI 设置已保存。没有发送请求。";});}
function saveKey(){return run(async()=> {
  if (!ai.value || JSON.stringify(config.value)!==JSON.stringify(ai.value.config)) throw "请先保存供应商、地址和模型。";
  try {ai.value=await desktop.saveAiKey(key.value);notice.value="已保存至系统凭据库。";}
  finally { key.value=""; }
});}
function clearKey(){return run(async()=>{
  if (!ai.value || JSON.stringify(config.value)!==JSON.stringify(ai.value.config)) throw "请先保存供应商和地址。";
  ai.value=await desktop.clearAiKey();key.value="";notice.value="此地址的已保存凭据已移除。";
});}
</script>

<template>
<section class="overlay-panel" aria-label="应用设置">
  <div class="panel-heading"><h2>设置</h2><button type="button" :disabled="busy||updateStatus?.phase==='installing'" @click="emit('close')">关闭</button></div>
  <nav class="panel-tabs" aria-label="设置类别"><button :aria-pressed="tab==='display'" :disabled="busy||updateStatus?.phase==='installing'" @click="tab='display'">外观与窗口</button><button :aria-pressed="tab==='ai'" :disabled="busy||updateStatus?.phase==='installing'" @click="tab='ai'">AI 助手</button><button :aria-pressed="tab==='about'" :disabled="busy||updateStatus?.phase==='installing'" @click="tab='about'">关于</button></nav>
  <div class="panel-scroll">
    <template v-if="tab==='display'">
      <label>显示方式<select v-model="display.mode"><option value="full">完整清单</option><option value="compact">精简悬浮窗（置顶）</option><option value="edge">单项边角贴条（置顶）</option><option value="menu">仅菜单栏（按需打开）</option></select></label>
      <label>悬浮窗显示<select v-model="display.focus"><option value="priority">最重要事项优先</option><option value="deadline">最近截止事项</option><option value="today">今日未完成（含逾期）</option></select></label>
      <label>悬浮窗事项数量<select v-model.number="display.count"><option :value="1">1 项</option><option :value="2">2 项</option><option :value="3">3 项</option></select></label>
      <label class="checklabel"><input type="checkbox" v-model="display.snapEdge"> 进入单项贴条时自动吸附最近边角</label><p class="muted">拖动标题区可调整位置，也可手动贴到最近边角；不会自动收起。</p>
      <label class="checklabel"><input type="checkbox" v-model="display.marqueeTitles"> 悬浮窗长标题自动缓慢滚动</label><p class="muted">仅超出宽度的标题滚动；悬停、键盘聚焦时暂停，系统减少动态效果时停用。</p>
      <label>主题<select v-model="display.theme"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
      <label>窗口材质<select v-model="display.surface"><option value="system">系统玻璃材质</option><option value="dense">低透明度（更清晰）</option><option value="opaque">不透明</option></select></label>
      <label class="checklabel"><input type="checkbox" :checked="launch===true" :disabled="launch===null" @change="launch=($event.target as HTMLInputElement).checked"> 开机自动启动</label>
      <p class="muted">关闭窗口后可从菜单栏/系统托盘重新显示；退出才停止运行。{{ launch===null ? '当前系统无法读取开机启动状态。' : '' }}</p>
      <button class="primary wide" :disabled="busy" @click="saveDisplay">保存窗口设置</button>
    </template>
    <template v-else-if="tab==='ai'">
      <p class="muted">AI 可选；不配置也可完整离线使用。每次发送前先确认任务、提示词和服务商。调用可能产生费用。</p>
      <label class="checklabel"><input type="checkbox" v-model="config.enabled"> 启用 AI 助手</label>
      <label>供应商<select v-model="config.provider" @change="providerChanged"><option value="deepseek">DeepSeek</option><option value="compatible">自定义兼容接口</option></select></label>
      <label>API 基础地址<input v-model="config.baseUrl" type="url" placeholder="https://服务商地址/v1" autocomplete="off"></label>
      <label>模型名称<input v-model="config.model" placeholder="输入服务商实际模型名" autocomplete="off"></label>
      <h3>场景提示词</h3>
      <label>场景<select v-model="promptScenario"><option v-for="(label,id) in scenarioLabels" :key="id" :value="id">{{label}}</option></select></label>
      <p class="muted">{{scenarioDescriptions[promptScenario]}}</p>
      <textarea v-model="config.prompts[promptScenario]" :maxlength="1000" rows="3" aria-label="自定义场景提示词" placeholder="选填，例如每天先处理半小时内能完成的任务"></textarea>
      <button class="wide primary" :disabled="busy" @click="saveAI">保存 AI 设置</button>
      <h3>API Key · {{ ai?.credentialSaved ? '已保存' : '未保存' }}</h3>
      <p class="muted">只存在 macOS 钥匙串或 Windows 凭据管理器；切换地址需另行配置。不会显示原 Key，也不进入备份。</p>
      <label>新 API Key<input v-model="key" type="password" :disabled="!ai?.credentialSupported" autocomplete="new-password" spellcheck="false" placeholder="在此输入你的密钥"></label>
      <div class="actions"><button :disabled="busy || !ai?.credentialSupported || !key" @click="saveKey">安全保存</button><button :disabled="busy || !ai?.credentialSaved" @click="clearKey">删除此密钥</button></div>
      <p v-if="!ai?.credentialSupported" class="muted">当前环境未提供受支持的系统凭据库，无法调用付费模型。</p>
    </template>
    <UpdatePanel v-else :status="updateStatus"  :installation-blocked="installationBlocked||dirtySettings||busy" @changed="emit('update',$event)" />
    <p v-if="issue" role="alert" class="panel-error">{{issue}}</p>
    <p v-if="notice" role="status" class="muted">{{notice}}</p>
  </div>
</section>
</template>
