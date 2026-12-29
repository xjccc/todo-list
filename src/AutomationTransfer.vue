<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { actions, triggerLabel, type Rule } from "./automation";
import { pluginIssue, type Plugins } from "./automationPlugins";
import { exportTemplate, newTemplate, parseTemplate } from "./templateTransfer";

const props = defineProps<{ source?: Rule; plugins?: Plugins; busy: boolean }>();
const emit = defineEmits<{ cancel: []; copy: [content: string]; edit: [rule: Rule]; dirty: [value: boolean] }>();
const includeText = ref(false);
const pasted = ref("");
const item = ref("");
const status = ref("");
watch(pasted, value => {
  item.value = status.value = "";
  emit("dirty", !!value.trim());
});
const result = computed(() => {
  try {
    if (props.source) return { content: exportTemplate(props.source, includeText.value) };
    if (pasted.value.trim()) return { plan: parseTemplate(pasted.value) };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : "无法读取模板。" };
  }
  return {};
});
const plan = computed(() => result.value.plan);
const missing = computed(() => plan.value && pluginIssue(props.plugins, plan.value.steps));
const ready = computed(() => {
  if (props.busy || missing.value) return false;
  if (props.source) return !!result.value.content;
  if (!plan.value) return false;
  if (plan.value.link && !/^[a-zA-Z0-9_-]{1,128}$/.test(item.value)) return false;
  return plan.value.link !== "status" || !!status.value;
});
function proceed(event: MouseEvent) {
  if (!ready.value || event.detail > 1) return;
  if (result.value.content) emit("copy", result.value.content);
  else if (plan.value) emit("edit", newTemplate(plan.value, item.value, status.value));
}
</script>

<template>
  <div class="panel-scroll" :inert="busy">
    <template v-if="source">
      <strong>{{ source.steps.map(step => actions[step.kind]).join(" → ") }}</strong>
      <p>默认只分享步骤、时间和变量。连接、授权、链接、人员标题和待办资料不会带过来。</p>
      <label class="checklabel">
        <input type="checkbox" class="switch" v-model="includeText">附带可复用文字
      </label>
      <p v-if="includeText" class="warning">请核对名称、指令、正文、表格和控件，避免分享私人信息。</p>
      <label v-if="result.content">即将复制的内容
        <textarea readonly rows="5" :value="result.content" spellcheck="false" @focus="($event.target as HTMLTextAreaElement).select()"/>
      </label>
    </template>
    <template v-else>
      <label>模板内容
        <textarea v-model="pasted" rows="3" placeholder="在这里粘贴对方复制的模板" autocomplete="off" spellcheck="false" autocapitalize="off"/>
      </label>
      <section v-if="plan">
        <strong>{{ plan.name }}</strong>
        <p>{{ triggerLabel(plan) }} · {{ plan.steps.length }} 步 · 导入副本，不会执行</p>
        <p>{{ plan.steps.map(step => actions[step.kind]).join(" → ") }}</p>
        <p v-if="plan.steps.some(step => step.source==='week')" class="warning">继续编辑时会在本机按周筛选待办，请核对范围。</p>
        <label v-if="plan.link">本人的云效工作项 ID
          <input v-model.trim="item" maxlength="128" placeholder="使用你的工作项替换原关联">
        </label>
        <label v-if="plan.link==='status'">只在以下状态执行
          <input v-model.trim="status" maxlength="128" placeholder="请重新指定状态条件">
        </label>
      </section>
      <p>请核对每步指令，按需重选待办、填写自己的链接和目标，保存后再套用。</p>
    </template>
  </div>
  <p v-if="result.issue || missing" class="panel-error" role="alert">{{ result.issue || missing }}</p>
  <footer>
    <button type="button" :disabled="busy" @click="emit('cancel')">取消</button>
    <button type="button" class="primary" :disabled="!ready" @click="proceed">{{ source ? "复制到剪贴板" : "继续编辑" }}</button>
  </footer>
</template>

<style scoped>
textarea { width: 100%; font: 12px/1.5 ui-monospace, monospace; }
p.warning { color: var(--warning); }
</style>
