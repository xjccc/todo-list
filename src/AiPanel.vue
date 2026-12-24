<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import { desktop } from "./desktop";
import { localDay, localTime, operationId, priorityLabels, shortDateLabel, validDeadline, type Task } from "./tasks";
import { scenarioLabels, scenarioDescriptions } from "./assistant";
import type { AiAction, AiSettings, AiProposal, AiRequest, Scenario } from "./assistant";
import UiIcon from "./UiIcon.vue";

const { scrolling, onScroll } = useScrollActivity();
const props = defineProps<{ tasks: Task[]; today: string; now?: string; locked: boolean }>();
const emit = defineEmits<{ drag: [event: PointerEvent]; close: []; settings: []; apply: [expected: Task[], actions: AiAction[]]; date: [date: string, time: string | null] }>();
const scenarioIcons = { plan: "calendar", dates: "calendar", split: "layers", priority: "flag" } as const;
const actionLabels = { create: "新增待办", reschedule: "调整截止时间", setPriority: "调整优先级", split: "拆分任务（保留原任务）" };
const settings = shallowRef<AiSettings | null>(null);
const loading = ref(true);
const scenario = ref<Scenario>("plan");
const instruction = ref("");
const selected = ref<string[]>([]);
const outgoing = shallowRef<AiRequest | null>(null);
const proposal = ref<AiProposal | null>(null);
const expected = shallowRef<Task[]>([]);
const busy = ref(false);
const discarded = ref(false);
const issue = ref("");
const editor = ref<HTMLFormElement>();
const candidates = computed(() => props.tasks.filter(task => !task.completed));
const heading = computed(() => outgoing.value ? "确认发送" : proposal.value ? "建议预览 · 尚未保存" : "AI 助手");
const unavailable = computed(() => {
  const state = settings.value;
  if (!state) return "无法读取 AI 设置";
  if (!state.credentialSupported) return "当前系统不支持凭据库";
  if (state.credentialSaved === null) return "密钥状态未知";
  if (!state.config.enabled) return "尚未启用 AI 服务商";
  if (!state.credentialSaved) return "尚未保存 API Key";
  if (!state.endpoint || !state.config.model.trim()) return "请检查服务地址和模型";
  return "";
});

onMounted(async () => {
  try { settings.value = await desktop.aiSettings(); }
  catch { issue.value = "请打开设置重新读取服务商配置。"; }
  finally { loading.value = false; }
});

function changeScenario(next: Scenario) {
  if (scenario.value === next) return;
  scenario.value = next;
  selected.value = [];
  issue.value = "";
}

function preview() {
  if (busy.value || unavailable.value || !settings.value) return;
  const tasks = scenario.value === "dates" ? [] : candidates.value
    .filter(task => selected.value.includes(task.id))
    .map(task => ({ ...task, priority: task.priority ?? "normal" }));
  if (!instruction.value.trim() && !tasks.length) {
    issue.value = scenario.value === "dates" ? "请输入需要识别日期的文本。" : "请输入说明或选择相关任务。";
    return;
  }
  if (tasks.length > 20) { issue.value = "每次最多选择 20 项任务。"; return; }
  if ((scenario.value === "split" || scenario.value === "priority") && !tasks.length) {
    issue.value = "请先选择需要处理的待办。";
    return;
  }
  const now = new Date();
  outgoing.value = {
    scenario: scenario.value, day: localDay(now), localTime: localTime(now),
    instruction: instruction.value, tasks, config: settings.value.config,
  };
  issue.value = "";
}

async function send() {
  const request = outgoing.value;
  if (!request || busy.value) return;
  busy.value = true;
  discarded.value = false;
  outgoing.value = null;
  try {
    const response = await desktop.generateAi(operationId(), request);
    if (!discarded.value) {
      proposal.value = response;
      expected.value = request.tasks;
    }
  } catch (error) {
    if (!discarded.value) issue.value = String(error);
  } finally { busy.value = false; }
}

function validAction(action: AiAction) {
  if (action.type === "create") return !!action.title.trim() && validDeadline(action.dueDate, action.dueTime);
  if (action.type === "reschedule") return validDeadline(action.dueDate, action.dueTime);
  if (action.type === "split") return action.subtasks.length > 0 && action.subtasks.every(task => !!task.title.trim() && validDeadline(task.dueDate, task.dueTime));
  return true;
}

function apply() {
  const actions = proposal.value?.actions;
  if (!actions?.length || busy.value || props.locked || scenario.value === "dates") return;
  if (!actions.every(validAction) || !editor.value?.reportValidity()) return;
  emit("apply", expected.value, JSON.parse(JSON.stringify(actions)));
  emit("close");
}

function taskTitle(id: string) { return expected.value.find(task => task.id === id)?.title ?? id; }

type SuggestedDeadline = Pick<Task, "dueDate" | "dueTime"> | AiProposal;

function changeDate(item: SuggestedDeadline, event: Event) {
  const field = event.currentTarget as HTMLInputElement;
  if (field.validity.badInput) return;
  const date = field.value || null;
  if ("dueDate" in item) item.dueDate = date;
  else item.date = date;
  if (!date) item.dueTime = null;
}

function changeTime(item: SuggestedDeadline, event: Event) {
  const field = event.currentTarget as HTMLInputElement;
  if (!field.validity.badInput) item.dueTime = field.value || null;
}

function useDate() {
  const result = proposal.value;
  if (!result?.date || props.locked || !validDeadline(result.date, result.dueTime) || !editor.value?.reportValidity()) return;
  emit("date", result.date, result.dueTime ?? null);
  emit("close");
}
</script>

<template>
  <section class="overlay-panel assistant-panel" aria-label="AI 助手">
    <div class="panel-heading assistant-heading" @pointerdown="emit('drag', $event)">
      <h2 aria-live="polite">{{ heading }}</h2>
      <button aria-label="关闭" @click="discarded=true;emit('close')"><UiIcon name="x" /></button>
    </div>
    <div v-if="loading" class="assistant-empty muted" role="status">正在读取 AI 设置…</div>
    <div v-else-if="unavailable" class="assistant-empty">
      <UiIcon name="bot" :size="52" />
      <h3>{{ unavailable }}</h3>
      <p v-if="issue" class="muted" role="alert">{{ issue }}</p>
      <p v-else-if="settings?.credentialSupported && settings.credentialSaved===null" class="muted">请解锁系统凭据库或检查权限后重新读取。</p>
      <p v-else class="muted">仍可在本机离线管理待办。</p>
      <button class="wide primary" @click="emit('settings')">打开设置</button>
    </div>

    <div v-else-if="busy" role="status" class="assistant-empty">
      <p v-if="discarded">已放弃此请求结果。</p>
      <button v-else class="generating" aria-label="放弃结果" @click="discarded=true">
        <span class="spinner"></span>正在生成 · 放弃结果
      </button>
      <p class="muted">关闭或放弃只停止采用结果。请求已经发出，仍可能产生费用。</p>
    </div>

    <template v-else-if="outgoing && settings">
      <div class="panel-scroll inset-scroll send-preview" :class="{ scrolling }" @scroll="onScroll">
        <dl>
          <dt><UiIcon name="box" :size="16" />服务商</dt><dd>{{ outgoing.config.profileName }}</dd>
          <dt><UiIcon name="layers" :size="16" />模型</dt><dd>{{ outgoing.config.model }}</dd>
          <dt><UiIcon name="link" :size="16" />接口地址</dt><dd>{{ settings.endpoint }}</dd>
        </dl>
        <h3>将发送的待办（{{ outgoing.tasks.length }} 项）</h3>
        <ul v-if="outgoing.tasks.length" class="preview-list">
          <li v-for="task in outgoing.tasks" :key="task.id">
            {{ task.title }}
            <div class="muted">{{ task.dueDate||'无日期' }} {{ task.dueTime }} · {{ priorityLabels[task.priority] }}优先级 · ID {{ task.id }}</div>
          </li>
        </ul>
        <h3>发送内容</h3>
        <div class="message">
          <p>{{ scenarioLabels[outgoing.scenario] }} · 本地时间 {{ outgoing.day }} {{ outgoing.localTime }}</p>
          <p v-if="outgoing.instruction">补充说明　{{ outgoing.instruction }}</p>
          <p v-if="outgoing.config.prompts[outgoing.scenario]">自定义提示词　{{ outgoing.config.prompts[outgoing.scenario] }}</p>
          <p class="muted">未选任务不会发送。</p>
          <details>
            <summary>查看内置提示词</summary>
            <p>{{ settings.systemPrompt }}{{ '\n' }}{{ settings.scenarioPrompts[outgoing.scenario] }}</p>
          </details>
        </div>
      </div>
      <footer>
        <p class="hint muted"><UiIcon name="info" :size="16" />发送所选内容可能产生费用</p>
        <div class="assistant-actions">
          <button @click="outgoing=null">返回</button>
          <button class="primary" aria-label="确认发送（可能收费）" @click="send">确认发送</button>
        </div>
      </footer>
    </template>

    <template v-else-if="proposal">
      <form ref="editor" class="panel-scroll inset-scroll proposal" :class="{ scrolling }" @scroll="onScroll" @submit.prevent>
        <p v-if="proposal.summary">{{ proposal.summary }}</p>
        <template v-if="scenario==='dates'">
          <h3>{{ proposal.date ? '核对日期和截止时间' : '未识别到明确日期，可手动选择' }}</h3>
          <div class="chips">
            <input type="date" aria-label="日期" min="0001-01-01" max="9999-12-31"
              :value="proposal.date??''" @input="changeDate(proposal,$event)">
            <!-- A partial native time can have an empty value. Reset the control when its date is removed. -->
            <input :key="proposal.date ? 'timed' : 'undated'" type="time" aria-label="截止时间" step="60" :disabled="!proposal.date"
              :value="proposal.dueTime??''" @input="changeTime(proposal,$event)">
            <button v-if="proposal.dueTime" type="button" aria-label="清除时间" title="清除时间"
              @click="proposal.dueTime=null"><UiIcon name="x" :size="15" /></button>
          </div>
          <p v-if="!validDeadline(proposal.date,proposal.dueTime)" class="panel-error" role="alert">请检查日期和时间。</p>
          <p class="muted">请确认日期和上下午。时间可留空。到期提醒可在设置中开启。</p>
        </template>
        <p v-else-if="!proposal.actions.length" class="muted">没有待写入的操作。</p>
        <template v-else>
          <section v-for="(action,index) in proposal.actions" :key="action.type+action.id" class="suggestion">
            <div class="suggestion-title">
              <strong>{{ actionLabels[action.type] }}</strong>
              <button type="button" aria-label="移除" title="移除" @click="proposal.actions.splice(index,1)"><UiIcon name="x" :size="16" /></button>
            </div>
            <p v-if="action.type!=='create'">{{ taskTitle(action.id) }}</p>
            <div v-for="(item,i) in action.type==='split'?action.subtasks:[action]" :key="item.id" class="suggestion-fields">
              <input v-if="'title' in item" v-model="item.title" :aria-label="action.type==='split'?'步骤 '+(i+1):'标题'" maxlength="2000" required>
              <button v-if="action.type==='split'" type="button" class="remove-step" aria-label="移除此步骤" title="移除此步骤"
                @click="action.subtasks.splice(i,1)"><UiIcon name="trash" :size="15" /></button>
              <div class="chips">
                <template v-if="'dueDate' in item">
                  <input type="date" aria-label="日期" min="0001-01-01" max="9999-12-31"
                    :value="item.dueDate??''" @input="changeDate(item,$event)">
                  <input :key="item.dueDate ? 'timed' : 'undated'" type="time" aria-label="截止时间" step="60" :disabled="!item.dueDate"
                    :value="item.dueTime??''" @input="changeTime(item,$event)">
                  <button v-if="item.dueTime" type="button" aria-label="清除时间" title="清除时间"
                    @click="item.dueTime=null"><UiIcon name="x" :size="15" /></button>
                </template>
                <div v-if="'priority' in item" class="priority" :class="item.priority">
                  <UiIcon name="flag" :size="15" />
                  <select v-model="item.priority" :aria-label="action.type==='setPriority'?'新优先级':'优先级'">
                    <option value="high">高</option><option value="normal">普通</option><option value="low">低</option>
                  </select>
                </div>
              </div>
            </div>
            <p v-if="!validAction(action)" class="panel-error">请检查标题、日期、时间和步骤，或移除此建议。</p>
          </section>
        </template>
      </form>
      <footer class="assistant-actions">
        <button @click="proposal=null">放弃建议</button>
        <template v-if="scenario==='dates'">
          <button class="primary use-date" :disabled="locked||!proposal.date||!validDeadline(proposal.date,proposal.dueTime)" @click="useDate">使用此日期添加待办</button>
        </template>
        <button v-else class="primary" :disabled="locked||!proposal.actions.length||!proposal.actions.every(validAction)" @click="apply">
          确认写入 {{ proposal.actions.length }} 项
        </button>
      </footer>
    </template>

    <template v-else>
      <div class="panel-scroll inset-scroll compose" :class="{ scrolling }" @scroll="onScroll">
        <div class="scenario-grid" role="group" aria-label="智能操作">
          <button v-for="(label,id) in scenarioLabels" :key="id" :aria-pressed="scenario===id" @click="changeScenario(id)">
            <UiIcon :name="scenarioIcons[id]" :size="19" />{{ label }}
          </button>
        </div>
        <textarea aria-label="补充说明" rows="2" maxlength="2000" v-model="instruction"
          :placeholder="scenario==='dates'?'例如，明天上午 10 点前交周报':'补充说明…'"></textarea>
        <section v-if="scenario!=='dates'" class="task-picker" aria-label="本次允许发送的任务（默认不选）">
          <h3>本地待办（未完成）<span class="muted">{{ selected.length ? '已选 '+selected.length+' / 20' : '共 '+candidates.length+' 项' }}</span></h3>
          <p v-if="!candidates.length" class="muted">当前没有未完成的任务。</p>
          <label v-for="task in candidates" :key="task.id" class="checklabel">
            <input type="checkbox" v-model="selected" :aria-label="task.title" :value="task.id"
              :disabled="!selected.includes(task.id)&&selected.length>=20">
            <span>{{ task.title }}</span><small class="muted">{{ shortDateLabel(task.dueDate,today,false,task.dueTime,now) }}</small>
          </label>
        </section>
      </div>
      <footer>
        <p v-if="issue" class="panel-error" role="alert">{{ issue }}</p>
        <button class="wide primary" @click="preview">预览发送内容</button>
        <p class="hint muted"><UiIcon name="info" :size="16" />{{ scenarioDescriptions[scenario] }}</p>
      </footer>
    </template>
  </section>
</template>
<style scoped>
.assistant-panel { gap: 10px; min-width: 0; font-size: 13px; }
.assistant-heading h2 { font-size: 18px; font-weight: 650; }
.assistant-heading button, .suggestion-title button, .suggestion-fields .remove-step, .chips button {
  display: grid; place-items: center; width: 28px; height: 28px; padding: 0;
  border: 0; background: transparent; color: var(--muted); flex: none;
}
.assistant-panel .panel-scroll { padding: 4px; flex: 1; gap: 10px; }
.assistant-panel .panel-scroll > * { flex-shrink: 0; }
.assistant-panel p { margin: 0; line-height: 1.5; overflow-wrap: anywhere; }
.assistant-panel .panel-scroll h3 { font-size: 13px; font-weight: 650; }
.assistant-empty {
  display: flex; flex-direction: column; flex: 1; justify-content: center; align-items: center;
  gap: 13px; min-height: 0; padding: 10px; text-align: center; overflow-y: auto;
}
.assistant-empty h3 { margin: 0; font-size: 17px; }
.assistant-empty > svg { color: var(--accent); }
.assistant-empty button { margin-top: 10px; max-width: 225px; }
.assistant-empty .generating {
  display: flex; align-items: center; gap: 9px; border-radius: 20px; background: var(--subtle);
  border: 1px solid var(--outline); padding: 10px 16px;
}
.spinner { width: 15px; height: 15px; border-radius: 50%; border: 2px dotted; border-top-color: transparent; }
@media (prefers-reduced-motion: no-preference) {
  .spinner { animation: rotate 1s linear infinite; }
}
@keyframes rotate { to { transform: rotate(360deg); } }
.assistant-panel footer { display: grid; gap: 8px; padding: 0 4px; }
.assistant-panel .hint { display: flex; align-items: flex-start; gap: 7px; line-height: 1.45; }
.hint svg { margin-top: 1px; }
.hint:last-child { background: var(--subtle); padding: 6px 8px; border-radius: 9px; }
.assistant-panel .panel-error { max-height: 17vh; overflow-y: auto; font-size: 12px; }
.assistant-panel .assistant-actions { display: flex; gap: 10px; }
.assistant-actions button { flex: 1; min-height: 36px; border-radius: 10px; font-size: 13px; }
.assistant-actions .use-date { flex-grow: 1.4; }
.assistant-actions button:not(.primary) { background: var(--subtle); border: 1px solid var(--outline); }
.assistant-actions button:not(.primary):hover { background: var(--hover); }
.assistant-panel .wide { font-size: 14px; min-height: 35px; }
.scenario-grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 6px; }
.scenario-grid button[aria-pressed] {
  display: grid; justify-items: center; align-content: center; gap: 4px; min-height: 52px;
  border: 1px solid var(--outline); background: var(--field); box-shadow: var(--control-shadow);
  border-radius: 10px; font-size: 12px; font-weight: 550; padding: 6px 1px;
}
.scenario-grid button[aria-pressed="true"] { border-color: var(--tint-line); background: var(--tint); color: var(--accent); font-weight: 650; }
.scenario-grid button[aria-pressed="false"]:hover { background: var(--hover); }
.assistant-panel .compose textarea {
  font-size: 13px; line-height: 1.5; border: 1px solid var(--line); border-radius: 10px; resize: vertical;
  background: var(--subtle); padding: 8px 10px;
}
.compose textarea::placeholder { color: var(--muted); opacity: 1; }
.task-picker { border-top: 1px solid var(--line); padding-top: 9px; }
.task-picker h3 { display: flex; justify-content: space-between; gap: 8px; padding-bottom: 5px; }
.task-picker h3 span { font-weight: 400; }
.task-picker .checklabel {
  display: grid; grid-template-columns: auto minmax(0,1fr) auto; align-items: center; gap: 11px;
  min-height: 32px; padding: 6px 2px; line-height: 1.45; cursor: pointer;
}
.task-picker .checklabel + .checklabel { border-top: 1px solid var(--line); }
.task-picker .checklabel:hover { background: var(--hover); }
.task-picker input { margin: 0; width: 16px; height: 16px; accent-color: var(--accent-fill); cursor: pointer; }
.send-preview dl {
  display: grid; grid-template-columns: auto minmax(0,1fr); gap: 5px 10px; align-items: center; margin: 0;
  border-bottom: 1px solid var(--line); padding-bottom: 9px;
}
.send-preview dt { display: flex; align-items: center; gap: 7px; color: var(--muted); }
.send-preview dd, .message {
  margin: 0; overflow-wrap: anywhere; border: 1px solid var(--line); border-radius: 8px;
  background: var(--field); padding: 5px 8px; line-height: 1.4;
}
.preview-list { margin: 0; padding-left: 18px; font-size: 13px; overflow-wrap: anywhere; }
.preview-list li + li, .message p + p { margin-top: 5px; }
.message { background: var(--subtle); white-space: pre-wrap; }
.message summary { margin-top: 6px; cursor: pointer; color: var(--accent); font-weight: 550; }
.message details p { margin-top: 6px; font-size: 12px; }
.suggestion { display: grid; grid-template-columns: minmax(0,1fr); gap: 6px; padding: 9px 0; border-top: 1px solid var(--line); }
.suggestion-title, .chips, .priority { display: flex; align-items: center; gap: 7px; }
.suggestion-title { justify-content: space-between; }
.suggestion-title button:hover, .chips button:hover, .suggestion-fields .remove-step:hover { color: var(--danger); background: var(--error-surface); }
.suggestion-fields { display: grid; grid-template-columns: minmax(0,1fr); gap: 8px; align-items: center; }
.suggestion-fields:has(.remove-step) { grid-template-columns: minmax(0,1fr) auto; }
.suggestion-fields > input { font-size: 14px; font-weight: 550; border-radius: 9px; }
.chips { flex-wrap: wrap; grid-column: 1 / -1; }
.chips input[type=date], .chips input[type=time], .priority {
  width: auto; min-height: 31px; border: 0; border-radius: 9px; background: var(--tint); color: var(--accent);
  padding: 5px 7px; font-size: 13px;
}
.priority { gap: 0; padding-block: 3px; background: var(--subtle); color: var(--text); }
.priority.high { background: var(--error-surface); color: var(--danger); }
.priority.low { background: var(--soft); color: var(--muted); }
.priority select { background: transparent; color: inherit; border: 0; padding: 3px; }
.priority option { background: var(--surface); color: var(--text); }
@media (max-width: 345px) {
  .scenario-grid { gap: 4px; }
  .scenario-grid button[aria-pressed] { font-size: 11px; }
}
@media (forced-colors: active) {
  .scenario-grid button[aria-pressed="true"] { border-color: Highlight; }
}
</style>
