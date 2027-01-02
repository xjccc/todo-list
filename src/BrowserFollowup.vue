<script setup lang="ts">
import { ref, shallowRef, onBeforeUnmount } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { operationId } from "./tasks";
import { desktop } from "./desktop";
import { hasPrivateWebPrompt } from "./browserTask";
import type { AiConfig } from "./assistant";
import { useActivationGuard } from "./useActivationGuard";

type Suggestion = { action: "read" | "search" | "fill" | "todo"; text: string; summary: string };
const props = defineProps<{ disabled: boolean; receipt?: string }>();
const emit = defineEmits<{ draft: [action: "read" | "search" | "fill", text: string]; todo: [title: string] }>();
const { guard, locked } = useActivationGuard();
const text = ref(props.receipt || "");
const origin = ref("");
const goal = ref("提取下一项待办，保留明确的时间和负责人");
const issue = ref("");
const model = shallowRef<AiConfig>();
const answer = ref<Suggestion>();
const busy = ref(false);
let disposed = false;
onBeforeUnmount(() => { disposed = true; });

async function receive() {
  if (busy.value || props.disabled || props.receipt || text.value) return;
  busy.value = true;
  issue.value = "";
  try {
    const data = await invoke<unknown>("browser_reference_take");
    if (!data || typeof data !== "object" || !("origin" in data) || typeof data.origin !== "string"
      || !("text" in data) || typeof data.text !== "string" || !data.text.trim() || Array.from(data.text).length > 4000)
      throw Error();
    origin.value = data.origin;
    text.value = data.text;
    guard();
  } catch (e) { issue.value = typeof e === "string" ? e : "暂时无法取用引用，请检查 Chrome 扩展连接。"; }
  finally { busy.value = false; }
}

function reset() {
  issue.value = "";
  answer.value = undefined;
  model.value = undefined;
}
function localDraft() {
  reset();
  answer.value = {action:"todo", text:Array.from(text.value.trim().split(/\r?\n/)[0]).slice(0,120).join(""),summary:""};
  guard();
}
function checkedSuggestion(result: unknown): Suggestion {
  if (!result || typeof result !== "object" || Object.keys(result).length !== 3
      || !("action" in result) || !("text" in result) || typeof result.text !== "string"
      || !("summary" in result) || typeof result.summary !== "string" || !result.summary.trim()
      || Array.from(result.summary).length > 600) throw Error();
  const { action, summary, text } = result;
  if (action !== "read" && action !== "search" && action !== "todo" && action !== "fill") throw Error();
  const max = action === "read" ? 0 : action === "fill" ? 1000 : 120;
  if (Array.from(text).length > max || (max && !text.trim()) || /[{}]/.test(text)
      || /\p{Cc}/u.test(action === "fill" ? text.replaceAll("\n","") : text)
      || hasPrivateWebPrompt(text)) throw Error();
  return { action, summary, text };
}

async function suggest() {
  if (busy.value || props.disabled || locked.value || !goal.value.trim() || !text.value.trim()) return;
  if (hasPrivateWebPrompt(goal.value) || hasPrivateWebPrompt(text.value)) {
    issue.value = "描述或网页资料可能包含敏感内容，请移除后再发送。";
    return;
  }
  issue.value = "";
  answer.value = undefined;
  busy.value = true;
  try {
    const config = model.value;
    if (!config) {
      const settings = await desktop.aiSettings();
      if (disposed) return;
      if (!settings.config.enabled || !settings.credentialSaved) throw "请先配置 AI，也可以在本机生成待办草稿。";
      model.value = settings.config;
    } else {
      model.value = undefined;
      const result = await invoke<unknown>("browser_suggest", {config, requestId:operationId(), approved:true,
        goal:goal.value, excerpt:text.value});
      if (disposed) return;
      answer.value = checkedSuggestion(result);
    }
  } catch (e) { issue.value = typeof e === "string" ? e : "未获得可核对的建议，请查看 AI 设置。"; }
  finally { busy.value = false; guard(); }
}
</script>
<template>
  <details class="followup">
    <summary>{{ receipt ? "根据结果起草下一步" : "取用 Chrome 引用" }}</summary>
    <template v-if="!text && !origin && !receipt">
      <p>在已登录的标签页打开扩展，选择「引用本页」或「引用选区」，预览后发送。10 分钟内可取用一次。</p>
      <button type="button" :disabled="disabled || busy" @click="receive">取用最近引用</button>
    </template>
    <template v-else>
      <p v-if="origin">{{ origin }} · 仅保留在当前面板，离开后清除。</p>
      <label>网页资料（可删减）
        <textarea v-model="text" :disabled="busy" rows="4" maxlength="4000" spellcheck="false" @input="reset"/>
      </label>
      <label>希望下一步做什么
        <input v-model="goal" :disabled="busy" maxlength="200" @input="reset">
      </label>
      <p v-if="model" class="warning">即将把上方目标和资料发给 {{ model.profileName }} · {{ model.model }}（{{ model.baseUrl }}）。仅生成建议。</p>
      <div class="choices">
        <button type="button" v-if="!model" :disabled="busy || disabled || locked || !text.trim()" @click="localDraft">本机起草待办</button>
        <button type="button" v-else :disabled="busy" @click="reset">取消发送</button>
        <button type="button" :disabled="busy || disabled || locked || !goal.trim() || !text.trim()" @click="suggest">{{ busy ? "处理中…" : model ? "确认发送并分析" : "AI 建议下一步" }}</button>
      </div>
      <template v-if="answer">
        <p v-if="answer.summary" class="result">{{ answer.summary }}</p>
        <template v-if="answer.action==='todo'">
          <label>待办标题<input v-model="answer.text" maxlength="120"></label>
          <button type="button" :disabled="disabled || locked || !answer.text.trim()" @click="emit('todo', answer.text.trim())">确认创建待办</button>
        </template>
        <template v-else>
          <p>{{ answer.action==='read' ? "继续读取" : answer.action==='search' ? "搜索" : "预填" }} {{ answer.text }}</p>
          <p>请在编辑器中亲自指定网址和控件，预览并确认后才能执行。</p>
          <button type="button" :disabled="disabled || locked" @click="emit('draft', answer.action, answer.text)">编辑网页草稿</button>
        </template>
      </template>
    </template>
    <p v-if="issue" class="warning" role="alert">{{ issue }}</p>
  </details>
</template>
<style scoped>
.followup { margin: 6px 0; min-width: 0; font-size: 12px; overflow-wrap: anywhere; }
summary { color: var(--brand-ink); cursor: pointer; padding: 5px 0; }
label { display: grid; gap: 4px; margin: 8px 0; }
input, textarea { min-width: 0; width: 100%; font-size: 13px; }
.choices { display: flex; flex-wrap: wrap; gap: 5px; }
button { white-space: normal; }
.result { white-space: pre-wrap; }
</style>
