<script setup lang="ts">
import { computed } from "vue";
import { acceptsPrevious, makeStep, type ActionKind, type Step } from "./automation";
import { browserActions } from "./browserTask";
import UiSelect from "./UiSelect.vue";

const props = defineProps<{ previous?: ActionKind }>();
const step = defineModel<Step>({ required: true });
const targetRequired = computed(() => ["fill", "click"].includes(step.value.field));
const variables = computed(() => ["待办.标题", ...(acceptsPrevious("browser", props.previous) ? ["上一步.结果"] : [])]);

function changeAction(field: string) {
  if (field !== step.value.field) step.value = { ...makeStep("browser"), url: step.value.url, field };
}
</script>

<template>
  <label>网页地址
    <input type="url" required v-model.trim="step.url" placeholder="https://example.org/" maxlength="2048" autocomplete="off">
  </label>
  <label>网页操作
    <UiSelect label="网页操作" :model-value="step.field" :options="browserActions" @update:model-value="changeAction"/>
  </label>
  <label v-if="step.field==='readBatch'">其余网页地址
    <textarea v-model="step.text" rows="3" maxlength="1000" required placeholder="每行一个同站 HTTPS 地址，最多再加 3 页"></textarea>
  </label>
  <label v-else>控件名称{{ targetRequired ? "" : "（可选）" }}
    <input v-model.trim="step.target" :required="targetRequired" maxlength="100"
      :placeholder="targetRequired ? '使用页面显示的准确名称' : step.field==='read' ? '留空读取标题和正文' : '留空匹配唯一搜索框'">
  </label>
  <template v-if="step.field==='fill' || step.field==='search'">
    <label>{{ step.field==="fill" ? "预填内容" : "搜索词" }}
      <textarea v-model="step.text" rows="2" required maxlength="1000" placeholder="请勿填写密码、验证码或密钥"></textarea>
    </label>
    <div class="variables">
      <button v-for="variable in variables" :key="variable" type="button"
        :disabled="step.text.length + variable.length + 4 > 1000"
        @click="step.text += '{{' + variable + '}}'">{{ variable }}</button>
    </div>
  </template>
  <p v-if="step.field==='read'">读取结果保存在本机执行记录，最多 4000 字。网页内容可能包含私人信息。</p>
  <p v-else-if="step.field==='readBatch'">一起确认 2 至 4 个固定地址，逐页只读。结果合计最多 4000 字，保存在本机执行记录。</p>
  <p v-else-if="step.field==='search'">仅支持同一网站的 GET 搜索。搜索词可能保留在浏览历史中。</p>
  <p v-else-if="step.field==='fill'">仅预填空白普通文本框，不点击提交。网站可能自动保存。</p>
  <p v-else>只支持普通按钮和同源链接。发送、提交、付款等操作请手动完成。</p>
  <p>使用当前 Chrome 登录态。请在「执行中心 → 连接 → 浏览器扩展」安装与桌面端匹配的连接版。首次访问需在扩展中授权。</p>
</template>

<style scoped>
.variables { display: flex; flex-wrap: wrap; gap: 5px; }
.variables button { color: var(--brand-ink); font-size: 12px; padding: 5px 7px; }
</style>
