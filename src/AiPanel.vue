<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from "vue";
import { desktop } from "./desktop";
import { localDay, operationId, priorityLabels } from "./tasks";
import type { Task } from "./tasks";
import { scenarioLabels, scenarioDescriptions } from "./assistant";
import UiIcon from "./UiIcon.vue";
import type { AiAction, AiSettings, AiProposal, AiRequest, Scenario } from "./assistant";

const props=defineProps<{tasks:Task[];today:string;locked:boolean}>();
const emit=defineEmits<{close:[]; settings:[]; apply:[expected:Task[],actions:AiAction[]]; date:[date:string]}>();
const settings=ref<AiSettings|null>(null);
const scenario=ref<Scenario>("plan");
const instruction=ref("");
const selected=ref<string[]>([]);
const outgoing=shallowRef<AiRequest|null>(null);
const proposal=ref<AiProposal|null>(null);
const expected=ref<Task[]>([]);
const busy=ref(false);
const discarded=ref(false);
const issue=ref("");
const candidates=computed(()=>props.tasks.filter(t=>!t.completed));
const ready=computed(()=>!!settings.value?.config.enabled && !!settings.value.credentialSaved && !busy.value);
onMounted(async()=>{
  try{settings.value=await desktop.aiSettings();}
  catch{issue.value="无法读取 AI 设置，请打开设置检查。";}
});
function changeScenario(){selected.value=[];outgoing.value=null;proposal.value=null;issue.value="";}
function preview(){
  if(!ready.value||!settings.value)return;
  if(!instruction.value.trim()&&!selected.value.length){issue.value="请输入说明或选择相关任务。";return;}
  if(selected.value.length>20){issue.value="每次最多选择 20 项任务。";return;}
  if((scenario.value==="split"||scenario.value==="priority")&&!selected.value.length){issue.value="请先选择需要处理的待办。";return;}
  outgoing.value={scenario:scenario.value,day:localDay(),instruction:instruction.value,tasks:scenario.value==="dates"?[]:candidates.value.filter(t=>selected.value.includes(t.id)).map(t=>({...t,priority:t.priority??"normal"})),config:JSON.parse(JSON.stringify(settings.value.config))};
  issue.value="";
}
async function send(){
  const request=outgoing.value;
  if(!request||busy.value)return;
  busy.value=true;issue.value="";discarded.value=false;outgoing.value=null;proposal.value=null;
  try {
    const response=await desktop.generateAi(operationId(),request);
    if(!discarded.value){proposal.value=JSON.parse(JSON.stringify(response));expected.value=request.tasks;}
  } catch(error){if(!discarded.value)issue.value=String(error);}
  finally{busy.value=false;}
}
function discard(){discarded.value=true;outgoing.value=null;proposal.value=null;}
function apply(){
  if(!proposal.value?.actions.length || busy.value || props.locked)return;
  const operations=JSON.parse(JSON.stringify(proposal.value.actions)) as AiAction[];
  emit("apply",JSON.parse(JSON.stringify(expected.value)),operations);
  emit("close");
}
function taskTitle(id:string){return expected.value.find(t=>t.id===id)?.title ?? id;}
function validAction(a:AiAction){
  const validDate=(date:string|null)=>date===null||/^\d{4}-\d{2}-\d{2}$/.test(date);
  if(a.type==="create")return !!a.title.trim()&&validDate(a.dueDate);
  if(a.type==="reschedule")return validDate(a.dueDate);
  if(a.type==="split")return a.subtasks.length>0&&a.subtasks.every(t=>!!t.title.trim()&&validDate(t.dueDate));
  return true;
}
function dateChange(event:Event){return (event.target as HTMLInputElement).value||null;}
</script>
<template>
<section class="overlay-panel assistant-panel" aria-label="AI 助手">
  <div class="panel-heading assistant-heading"><h2>AI 助手</h2><button aria-label="关闭" @click="discard();emit('close')"><UiIcon name="x" /></button></div>
  <div class="panel-scroll">
    <div v-if="!settings?.config.enabled || !settings?.credentialSaved" class="assistant-empty"><p class="muted">{{ settings?.credentialSaved===null ? '当前无法确认系统凭据状态，请解锁凭据库或检查权限后重试。' : '请先启用 AI 并安全保存 API Key。' }}任务仍然可离线处理。</p><button @click="emit('settings')">打开设置</button></div>
    <template v-else-if="!outgoing&&!proposal">
      <p class="provider-caption"><span class="provider-dot"></span>{{settings.config.profileName}} <span class="model-caption">{{settings.config.model}}</span></p>
      <label>智能操作<select v-model="scenario" :disabled="busy" @change="changeScenario"><option v-for="(label,id) in scenarioLabels" :value="id" :key="id">{{label}}</option></select></label>
      <p class="muted">{{scenarioDescriptions[scenario]}}</p>
      <label>补充说明<textarea rows="3" maxlength="2000" v-model="instruction" :disabled="busy" placeholder="例如：把做旅行攻略拆成三个步骤"></textarea></label>
      <fieldset v-if="scenario!=='dates'" :disabled="busy"><legend>本次允许发送的任务（默认不选）</legend>
        <p v-if="!candidates.length" class="muted">当前没有未完成的任务。</p>
        <label v-for="task in candidates" :key="task.id" class="checklabel"><input type="checkbox" v-model="selected" :value="task.id" :disabled="!selected.includes(task.id)&&selected.length>=20"> {{task.title}}</label>
      </fieldset>
      <button v-if="!busy" class="wide primary" :disabled="!ready" @click="preview">预览发送内容</button>
      <div v-else class="muted" role="status">AI 正在生成… <button @click="discard">放弃结果</button><p>关闭或放弃只停止采用本次结果；已发出请求可能仍产生费用，不会自动重发。</p><p v-if="discarded">已放弃此请求结果。</p></div>
    </template>
    <template v-else-if="outgoing">
      <h3>确认发送</h3>
      <p class="muted">发送至 {{outgoing.config.profileName}}：{{outgoing.config.baseUrl}}，模型：{{outgoing.config.model}}。可能产生费用。</p>
      <p>{{scenarioLabels[outgoing.scenario]}} · 本地日期 {{outgoing.day}}</p>
      <p v-if="outgoing.instruction">说明：{{outgoing.instruction}}</p>
      <p v-if="outgoing.config.prompts[outgoing.scenario]">自定义提示词：{{outgoing.config.prompts[outgoing.scenario]}}</p>
      <p class="muted">任务：{{outgoing.tasks.length}} 项（包含所列标题、日期、优先级及任务标识）</p>
      <ul class="preview-list"><li v-for="t in outgoing.tasks" :key="t.id">{{t.title}} · {{t.dueDate||'无日期'}} · {{priorityLabels[t.priority]}} · {{t.id}}</li></ul>
      <p class="muted">同时发送此场景的内置安全提示词。未选任务不会发送。</p>
      <div class="actions"><button @click="outgoing=null">返回</button><button class="primary" @click="send">确认发送（可能收费）</button></div>
    </template>
    <template v-else-if="proposal">
      <h3>建议预览 · 尚未保存</h3><p>{{proposal.summary}}</p>
      <template v-if="scenario==='dates'"><p>{{proposal.date||'未识别到明确日期'}}</p><button v-if="proposal.date" class="primary wide" @click="emit('date',proposal.date);emit('close')">使用此日期添加待办</button></template>
      <div v-for="(action,index) in proposal.actions" :key="index" class="action-preview">
        <div class="panel-heading"><strong>{{action.type==='create'?'新增待办':action.type==='reschedule'?'调整日期':action.type==='setPriority'?'调整优先级':'拆分任务（保留原任务）'}}</strong><button @click="proposal.actions.splice(index,1)">移除</button></div>
        <p v-if="action.type!=='create'">{{taskTitle(action.id)}}</p>
        <template v-if="action.type==='create'">
          <label>标题<input v-model="action.title" maxlength="2000"></label><label>日期<input type="date" :value="action.dueDate??''" @change="action.dueDate=dateChange($event)"></label>
          <label>优先级<select v-model="action.priority"><option value="high">高</option><option value="normal">普通</option><option value="low">低</option></select></label>
        </template>
        <label v-else-if="action.type==='reschedule'">日期 <input type="date" :value="action.dueDate??''" @change="action.dueDate=dateChange($event)"></label>
        <label v-else-if="action.type==='setPriority'">新优先级 <select v-model="action.priority"><option value="high">高</option><option value="normal">普通</option><option value="low">低</option></select></label>
        <template v-else>
          <div v-for="(sub,i) in action.subtasks" :key="sub.id" class="subtask">
            <label>步骤 {{i+1}}<input v-model="sub.title" maxlength="2000"></label>
            <label>日期<input type="date" :value="sub.dueDate??''" @change="sub.dueDate=dateChange($event)"></label>
            <label>优先级<select v-model="sub.priority"><option value="high">高</option><option value="normal">普通</option><option value="low">低</option></select></label>
            <button @click="action.subtasks.splice(i,1)">移除此步骤</button>
          </div>
        </template>
      </div>
      <p v-if="!proposal.actions.length&&scenario!=='dates'" class="muted">没有待写入的操作。</p>
      <div class="actions"><button @click="proposal=null">放弃建议</button><button class="primary" :disabled="locked||!proposal.actions.length||!proposal.actions.every(validAction)" @click="apply">确认写入 {{proposal.actions.length}} 项</button></div>
    </template>
    <p v-if="issue" class="panel-error" role="alert">{{issue}}</p>
  </div>
</section>
</template>
<style scoped>
.assistant-panel {gap:13px;}
.assistant-heading h2 {font-size:22px;font-weight:650;letter-spacing:-.035em;}
.assistant-heading button {width:30px;height:30px;display:grid;place-items:center;padding:0!important;border:0!important;border-radius:50%;color:var(--muted);}
.assistant-heading svg {width:16px;height:16px;}
.assistant-panel .panel-scroll {gap:12px;}
.assistant-panel select,.assistant-panel input:not([type=checkbox]),.assistant-panel textarea {border-radius:10px;min-width:0;padding:9px 10px;}
.assistant-panel .panel-scroll h3 {font-size:15px;font-weight:650;}
.assistant-panel .panel-scroll button {border-radius:10px;}
.assistant-panel fieldset {border:0;padding:10px 0 7px;border-top:1px solid var(--line);border-radius:0;gap:8px;}
.assistant-panel legend {font-size:12px;color:var(--muted);padding:0 5px 0 0;}
.assistant-panel .checklabel {padding:2px 0;}
.assistant-panel .action-preview {border:0;border-top:1px solid var(--line);border-radius:0;padding:12px 0;}
.assistant-empty {padding:6px 0;display:grid;gap:12px;}
.assistant-empty button {justify-self:start;}
.provider-caption {display:flex;align-items:center;gap:7px;font-size:12px;font-weight:600;min-width:0;flex-wrap:wrap;color:var(--text);}
.provider-dot {width:6px;height:6px;background:var(--accent);border-radius:50%;flex-shrink:0;}
.model-caption {font-weight:400;color:var(--muted);overflow-wrap:anywhere;}
</style>
