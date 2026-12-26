<script setup lang="ts">
import { computed, ref, watch } from "vue";
import UiIcon from "./UiIcon.vue";
import { clearHabits } from "./habits";
import {
  readSmartSettings, saveSmartSettings, type SmartFeatures, type SmartMode,
  type SmartPolicy, type SmartSettings,
} from "./smartApi";

const props = defineProps<{ profileRevision: number; credentialSaved: boolean | null; disabled: boolean }>();
const emit = defineEmits<{ state: [state: { busy: boolean; dirty: boolean }] }>();
const modes: Record<SmartMode, string> = { local: "仅本地", hybrid: "智能混合", ai: "AI 优先" };
const options: Record<keyof SmartFeatures, string> = {
  title: "精简标题", icon: "匹配图标", lead: "建议提前量",
  schedule: "计划、跟进与重复", hint: "提醒文案", checklist: "拆分准备清单",
};

const settings = ref<SmartSettings>();
const draft = ref<SmartPolicy>();
const loading = ref(false);
const saving = ref(false);
const issue = ref("");
const notice = ref("");
const clearing = ref(false);
const dirty = computed(() => !!draft.value && JSON.stringify(draft.value) !== JSON.stringify(settings.value?.policy));
const ready = computed(() => settings.value?.ready && props.credentialSaved === true);
const usage = computed(() => settings.value?.usage);
const cost = computed(() => ((usage.value?.costMicro ?? 0) / 1_000_000).toFixed(4));
const usageLabel = computed(() => {
  if (!settings.value) return "";
  const { usage, policy } = settings.value;
  const limit = policy.limits.maxCalls ? " / " + policy.limits.maxCalls : "";
  return usage.calls + limit + " 次 · " + usage.tokens.toLocaleString("zh-CN") + " Token";
});
watch([dirty, saving], () => emit("state", { dirty: dirty.value, busy: saving.value }), { immediate: true });

function reset(data: SmartSettings) {
  settings.value = data;
  draft.value = { ...data.policy, limits: { ...data.policy.limits }, features: { ...data.policy.features } };
  clearing.value = false;
  issue.value = "";
  notice.value = "";
}

let readId = 0;
async function load() {
  const id = ++readId;
  loading.value = true;
  try {
    const data = await readSmartSettings();
    if (id !== readId) return;
    if (!data?.policy || !data.usage || data.policy.profileRevision !== props.profileRevision) {
      throw new Error("设置已更改");
    }
    reset(data);
  } catch {
    if (id !== readId) return;
    settings.value = draft.value = undefined;
    issue.value = "无法读取智能识别设置";
  } finally {
    if (id === readId) loading.value = false;
  }
}
watch(() => props.profileRevision, load, { immediate: true });

function choose(mode: SmartMode) {
  if (!draft.value || mode === draft.value.mode) return;
  draft.value.mode = mode;
  draft.value.autoSend = false;
}
function toggleAuto(event: Event) {
  const checkbox = event.currentTarget;
  if (!(checkbox instanceof HTMLInputElement) || !draft.value) return;
  draft.value.autoSend = checkbox.checked;
  if (checkbox.checked && !draft.value.limits.maxCalls) draft.value.limits.maxCalls = 30;
}

function setLimit(key: "budgetFen" | "rateMilli", factor: number, event: Event) {
  const target = event.currentTarget;
  if (!draft.value || !(target instanceof HTMLInputElement)) return;
  const n = target.valueAsNumber;
  draft.value.limits[key] = Number.isFinite(n) ? Math.round(n * factor) : NaN;
}

async function save() {
  const value = draft.value;
  if (!value || !dirty.value || saving.value || props.disabled) return;
  notice.value = issue.value = "";
  if (value.autoSend && (!ready.value || !value.limits.maxCalls)) {
    issue.value = "自动发送需要已启用的服务商、密钥和每日次数上限。";
    return;
  }
  if (value.limits.budgetFen && !value.limits.rateMilli) {
    issue.value = "请填写每千 Token 估算单价，或将费用预算设为 0。";
    return;
  }
  saving.value = true;
  try {
    reset(await saveSmartSettings(value));
    notice.value = "已保存智能识别设置";
    window.dispatchEvent(new Event("smart-prefs-changed"));
  } catch (error) {
    issue.value = String(error);
  } finally {
    saving.value = false;
  }
}

function forget() {
  try {
    clearHabits();
    notice.value = "已清除本机学习的提前量";
  } catch {
    issue.value = "清除失败，请检查本机存储";
  }
  clearing.value = false;
}
</script>
<template>
  <section aria-label="智能识别设置" class="smart">
    <div class="row heading">
      <h3><UiIcon name="sparkles" :size="16" />智能识别</h3>
      <small v-if="dirty">未保存</small>
      <button v-else type="button" :disabled="disabled || loading" @click="load">{{ loading ? "读取中…" : "刷新用量" }}</button>
    </div>
    <form v-if="settings && draft && usage" @submit.prevent="save" @input="notice='';issue=''">
      <fieldset :disabled="disabled || saving || loading">
        <div class="segments" role="group" aria-label="识别模式">
          <button v-for="(label,mode) in modes" :key="mode" type="button" :aria-pressed="draft.mode===mode"
            @click="choose(mode)">{{ label }}</button>
        </div>
        <p v-if="draft.mode==='local'" class="muted">主窗和快捷窗只使用本机规则。手动 AI 助手仍可独立使用。</p>
        <template v-else>
          <p class="muted">{{draft.mode==='hybrid' ? '本机优先，复杂内容再用 AI。' : '优先使用 AI 识别，失败时保留本地结果。'}}</p>
          <p v-if="!ready" class="warning">请先启用服务商并保存密钥。当前仍可在本机录入。</p>
          <div class="consent">
            <label class="row">允许自动发送当前输入
              <input type="checkbox" class="switch" :disabled="!ready && !draft.autoSend"
                :checked="draft.autoSend" @change="toggleAuto">
            </label>
            <p class="muted">主窗与快捷窗会向「{{ settings.providerLabel }}」发送单条输入、本机时间、识别选项和提示词，可能产生费用。不会附带清单。</p>
            <p class="muted">{{draft.autoSend ? "暂停输入后即可发送，无需逐次确认。切换配置后需重新授权。" : "仅在你确认本次发送后调用。"}}</p>
          </div>
          <details>
            <summary>识别内容与提示词</summary>
            <div class="options">
              <label v-for="(label,id) in options" :key="id">
                <input type="checkbox" v-model="draft.features[id]">{{ label }}
              </label>
            </div>
            <textarea v-model="draft.prompt" aria-label="智能录入提示词" rows="3" maxlength="1000"
              placeholder="如「下班」指 17:30。不要填写密钥或隐私信息。"></textarea>
            <p class="muted">日期和时分默认识别。更换服务商配置或密钥后，请重新核对识别提示词。</p>
          </details>
        </template>
        <label class="row">启动时推荐今日三件事
          <input type="checkbox" v-model="draft.dailyPlan" class="switch">
        </label>
        <label class="row">学习我的提醒时间
          <input type="checkbox" v-model="draft.learn" class="switch">
        </label>
        <p class="muted">两项仅在本机处理。连续两次为同一场景选择相同提前量后，优先建议这个时间。</p>
        <div v-if="clearing" class="row">
          <span>清除已学习的提前量？</span>
          <button type="button" @click="clearing=false">取消</button>
          <button type="button" @click="forget">确认清除</button>
        </div>
        <button v-else type="button" class="clear" @click="clearing=true">清除学习记录</button>
        <div class="meter">
          <div class="row"><strong>今日 AI 用量</strong><span>{{ settings.day }}</span></div>
          <div>{{ usageLabel }}</div>
          <div v-if="usage.calls > usage.unpricedCalls || settings.policy.limits.rateMilli">约 ¥{{ cost }}
            <span v-if="settings.policy.limits.budgetFen"> / ¥{{ (settings.policy.limits.budgetFen/100).toFixed(2) }}</span>
          </div>
          <div v-if="usage.estimatedCalls" class="muted">{{usage.estimatedCalls}} 次未收到用量，按预留值统计</div>
          <div v-if="usage.unpricedCalls" class="muted">{{usage.unpricedCalls}} 次未设单价，未计费估算</div>
        </div>
        <label class="row">每日请求上限（次）
          <input type="number" min="0" max="10000" step="1" required v-model.number="draft.limits.maxCalls">
        </label>
        <label class="row">每千 Token 单价（元）
          <input type="number" min="0" max="1000" step="0.001" required :value="draft.limits.rateMilli/1000"
            @input="setLimit('rateMilli',1000,$event)">
        </label>
        <label class="row">每日费用预算（元）
          <input type="number" min="0" max="10000" step="0.01" required :value="draft.limits.budgetFen/100"
            @input="setLimit('budgetFen',100,$event)">
        </label>
        <p class="muted">0 表示不限额或未定价。所有服务商、AI 助手和动效共用额度。根据请求字节数和最大输出预留用量，收到 Token 数据后按设置的单价估算。实际费用以服务商账单为准。</p>
        <div v-if="dirty" class="actions">
          <button type="button" @click="reset(settings)">还原</button>
          <button type="submit" class="primary">{{ saving ? "保存中…" : "保存识别设置" }}</button>
        </div>
      </fieldset>
    </form>
    <p v-if="issue" :class="settings?'panel-error':'muted'" :role="settings?'alert':'status'">{{ issue }}</p>
    <p v-else-if="notice" role="status" class="muted">{{notice}}</p>
  </section>
</template>
<style scoped>
.smart { display:grid; gap:10px; min-width:0; border-top:1px solid var(--line); padding-top:12px; }
.smart > *, form, fieldset { min-width:0; }
fieldset { display:grid; grid-template-columns:minmax(0,1fr); gap:11px; border:0; margin:0; padding:0; }
.row, h3, .options label { display:flex; align-items:center; gap:7px; }
.row { justify-content:space-between; line-height:1.4; }
h3 { font-weight:600; font-size:15px; }
h3 svg, .heading small { color:var(--brand-ink); }
.segments button { font-size:12px; padding-inline:1px; min-height:31px; }
.muted, .warning { font-size:12px; line-height:1.55; }
.warning { color:var(--warning); }
input[type="number"] { width:92px; flex:none; padding:6px; }
.consent, .meter { display:grid; gap:6px; padding:10px; border:1px solid var(--outline); border-radius:12px; }
.consent { background:var(--subtle); }
.meter { color:var(--brand-ink); font-variant-numeric:tabular-nums; background:var(--brand-soft); }
.meter .row span { font-size:12px; }
.options { display:grid; grid-template-columns:1fr 1.25fr; gap:8px; padding:10px 0; }
.options label { font-size:12px; }
summary { cursor:pointer; font-weight:550; }
textarea { resize:vertical; line-height:1.5; }
.clear { justify-self:start; }
.actions { position:sticky; bottom:0; padding:6px 0; background:var(--surface); display:grid; grid-template-columns:1fr 1.6fr; gap:8px; }
</style>
