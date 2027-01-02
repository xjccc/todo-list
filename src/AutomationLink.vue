<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import { automation, type Workitem } from "./automation";
import UiIcon from "./UiIcon.vue";

const workitemId = defineModel<string>("workitemId", { required: true });
const requireStatus = defineModel<string>("requireStatus", { required: true });
const projectId = ref("");
const keyword = ref("");
const selected = shallowRef<Workitem>();
const matches = shallowRef<Workitem[]>();
const searching = ref(false);
const error = ref("");
let generation = 0;

function invalidate() {
  generation++;
  matches.value = undefined;
  error.value = "";
  searching.value = false;
}
watch([projectId, keyword, workitemId], invalidate, { flush: "sync" });
async function search() {
  if (searching.value || !projectId.value) return;
  invalidate();
  const request = generation;
  searching.value = true;
  try {
    const result = await automation.search(projectId.value, keyword.value);
    if (request === generation) matches.value = result;
  } catch (reason) {
    if (request === generation) error.value = String(reason);
  } finally {
    if (request === generation) searching.value = false;
  }
}
function choose(item: Workitem) {
  invalidate();
  selected.value = item;
  workitemId.value = item.id;
}
</script>

<template>
  <details :open="!!workitemId" class="link">
    <summary><UiIcon name="link" :size="14"/> 关联云效{{ workitemId ? " · 已选择" : "（可选）" }}</summary>
    <div class="link-body">
      <label>工作项 ID<input v-model.trim="workitemId" placeholder="填写唯一 ID 或在下方搜索" maxlength="128" pattern="[A-Za-z0-9_\-]+"></label>
      <p v-if="selected && workitemId===selected.id">{{ selected.number }} · {{ selected.title }} · {{ selected.status }}</p>
      <label>只在以下状态执行
        <input v-model.trim="requireStatus" placeholder="如 进行中，留空不限" maxlength="128">
      </label>
      <details>
        <summary>在云效项目中搜索</summary>
        <div class="link-body">
          <input aria-label="云效项目 ID" placeholder="项目 ID" v-model.trim="projectId" maxlength="128">
          <div class="search">
            <input aria-label="搜索工作项" placeholder="标题关键词" v-model.trim="keyword" @keydown.enter.prevent="!$event.isComposing && search()">
            <button type="button" :disabled="!projectId || searching" @click="search">{{ searching ? '查询中' : '搜索' }}</button>
          </div>
          <p v-if="error" role="alert" class="panel-error">{{ error }}</p>
          <p v-if="matches && !matches.length">未找到匹配项，可更换关键词再试。</p>
          <button type="button" class="item" v-for="item in matches" :key="item.id" @click="choose(item)">
            {{ item.number }} · {{ item.title }}<p>{{ item.status }} · {{ item.id }}</p>
          </button>
        </div>
      </details>
    </div>
  </details>
</template>

<style scoped>
.link-body { display: grid; gap: 8px; margin-top: 8px; }
.link summary { color: var(--brand-ink); }
.search { display: flex; gap: 6px; }
.search button { white-space: nowrap; }
.item { text-align: left; overflow-wrap: anywhere; }
</style>
