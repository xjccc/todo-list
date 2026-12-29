<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { Step } from "./automation";
import { sessionCandidates, type Materials } from "./sessionMaterials";

const props = defineProps<{ taskId: string; readonly?: boolean }>();
const step = defineModel<Step>({ required: true });
const results = shallowRef<Materials>();
const error = ref("");
const refresh = ref(0);

const useWeek = computed({
  get: () => step.value.source === "week" || !!step.value.field,
  set: enabled => {
    if (enabled) step.value.source = "week";
    else {
      delete step.value.source;
      delete step.value.sourceIds;
      step.value.field = "";
    }
  },
});
const keyword = computed({
  get: () => step.value.field,
  set: value => {
    step.value.field = value;
    // Clearing an older, keyword-only rule must never switch to the entire week.
    if (!value && !step.value.source) delete step.value.sourceIds;
  },
});
const supplement = computed({
  get: () => step.value.material ?? "",
  set: value => {
    if (value) step.value.material = value;
    else delete step.value.material;
  },
});
watch([useWeek, () => props.taskId, () => step.value.target, keyword, refresh],
  ([enabled, taskId, date, field], _, onCleanup) => {
    results.value = undefined;
    error.value = "";
    if (!enabled) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const data = await sessionCandidates(taskId, date, field);
        if (!stale) results.value = data;
      } catch (reason) {
        if (!stale) error.value = String(reason) || "无法读取本机待办";
      }
    }, props.readonly ? 0 : 150);
    onCleanup(() => { stale = true; clearTimeout(timer); });
  }, { immediate: true });

const eligible = computed(() => results.value?.eligible ?? []);
const dynamic = computed(() => step.value.sourceIds === undefined);
const selected = computed(() => new Set(step.value.sourceIds ?? eligible.value.map(row => row.id)));
const chosen = computed(() => eligible.value.filter(row => selected.value.has(row.id)));
const missing = computed(() => selected.value.size - chosen.value.length);
function toggle(id: string) {
  const ids = new Set(selected.value);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  if (ids.size <= 100) step.value.sourceIds = [...ids];
}
const explanation = computed(() => {
  const data = results.value;
  if (!data) return "";
  if (missing.value) return "有 " + missing.value + " 条已勾选待办不在当前范围，执行时会停止。请重新选择。";
  if (chosen.value.length) return "";
  if (!data.inRange) return "这段时间没有可用记录。旧待办可能缺少录入或完成日期。";
  if (!data.matched) return "标题没有匹配「" + keyword.value + "」。";
  if (!eligible.value.length) return "匹配的标题都含链接或疑似敏感内容，已排除。";
  return "未勾选待办。";
});
</script>

<template>
  <div class="materials">
    <template v-if="readonly">
      <p>{{ useWeek ? keyword ? "待办标题含「" + keyword + "」" : "按周选取，不限标题" : "不读取其他待办" }}</p>
    </template>
    <template v-else>
      <label class="checklabel"><input type="checkbox" class="switch" v-model="useWeek">按周选取待办</label>
      <label v-if="useWeek">待办标题关键词（可选）
        <input v-model.trim="keyword" maxlength="64" :placeholder="step.source ? '留空不限标题' : '清空后不读取其他待办'">
      </label>
    </template>
    <template v-if="useWeek">
      <p v-if="error" class="warning" role="alert">{{ error }} <button type="button" @click="refresh++">重新读取</button></p>
      <p v-else-if="!results" role="status">正在本机筛选…</p>
      <template v-else>
        <p>{{ results.start }} 至 {{ results.end }} · 含截至 <span class="day">{{ results.next }}</span> 的下周安排</p>
        <p role="status">范围内 {{ results.inRange }} 条 · 匹配 {{ results.matched }} 条 · 排除 {{ results.excluded }} 条</p>
        <p v-if="results.excluded">已排除含链接或疑似敏感内容的标题。</p>
        <p v-if="explanation" class="warning">{{ explanation }}
          <template v-if="!missing">{{ supplement.trim() ? "当前仅使用补充资料。" : "可手动补充资料。执行时若仍无资料，将停止发送。" }}</template>
        </p>
        <button v-if="!readonly && !results.matched && results.inRange && keyword" type="button"
          @click="step.source='week'; keyword=''">清除关键词，按周选取</button>
        <details v-if="eligible.length || missing">
          <summary>{{ dynamic ? '跟随匹配结果' : '仅用勾选项' }} · 已选 {{ chosen.length }} 条</summary>
          <p v-if="dynamic">执行时会重新筛选，发送前请核对实际内容。</p>
          <div v-if="!readonly" class="tools">
            <button type="button" :disabled="dynamic" @click="delete step.sourceIds">跟随匹配结果</button>
            <button type="button" :disabled="!selected.size" @click="step.sourceIds=[]">清空选择</button>
          </div>
          <p v-if="!readonly && selected.size>100">如需指定待办，请先清空选择，最多勾选 100 条。</p>
          <div class="candidates">
            <template v-if="readonly"><p v-for="item in chosen" :key="item.id">{{ item.title }}</p></template>
            <template v-else>
              <label v-for="item in eligible" :key="item.id" class="checklabel">
                <input type="checkbox" :checked="selected.has(item.id)" @change="toggle(item.id)"
                  :disabled="selected.size>100 || (selected.size===100 && !selected.has(item.id))">
                {{ item.title }}
              </label>
            </template>
          </div>
        </details>
      </template>
    </template>
    <template v-if="readonly">
      <p v-if="supplement" class="supplement">补充资料 · {{ supplement }}</p>
    </template>
    <template v-else>
      <label>补充资料（可选）
        <textarea v-model="supplement" maxlength="2000" rows="2" placeholder="可补充旧记录，每行一项，不含链接和敏感信息"></textarea>
      </label>
      <p v-if="supplement">补充资料随操作保存在本机，每次执行都会使用。发送前请核对。</p>
    </template>
  </div>
</template>

<style scoped>
.materials { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; }
.materials .warning { color: var(--warning); }
.day { white-space: nowrap; }
.supplement { white-space: pre-wrap; user-select: text; }
summary { font-size: 13px; }
.tools { display: flex; flex-wrap: wrap; gap: 4px; padding-block: 5px; }
.materials button { font-size: 12px; padding: 5px; }
.candidates { display: grid; gap: 4px; max-height: 128px; overflow-y: auto; }
.candidates .checklabel { padding: 3px; }
.candidates input { margin: 0; flex: none; accent-color: var(--brand-ink); }
</style>
