<script setup lang="ts">
import { pluginLabels, type Plugins } from "./automationPlugins";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ plugins?: Plugins; disabled: boolean }>();
const emit = defineEmits<{ toggle: [key: keyof Plugins] }>();
const items = [
  { key: "desktop", icon: "monitor", detail: "由 agent-desktop 读取控件、填写内容和点击按钮。停用后也会停止预检。" },
  { key: "session", icon: "bot", detail: "用当前 AI 服务商或本机 Codex CLI 新建独立会话。发送资料前单独确认。" },
  { key: "feishu", icon: "rows", detail: "向文档追加正文或填写表格空行，写入前需确认。Mac 新建步骤默认用 Chrome，无需安装飞书 CLI。" },
] as const;
function change(key: keyof Plugins, event: Event) {
  if (event.target instanceof HTMLInputElement) event.target.checked = !!props.plugins?.[key];
  if (!props.disabled) emit("toggle", key);
}
</script>

<template>
  <div v-if="plugins" class="panel-scroll">
    <p>AI 只使用已开启的插件。开关立即生效，系统权限和服务登录需另行设置。</p>
    <section v-for="item in items" :key="item.key">
      <label class="checklabel">
        <UiIcon :name="item.icon" :size="16"/>
        <strong>{{ pluginLabels[item.key] }}</strong>
        <input type="checkbox" class="switch" :aria-label="pluginLabels[item.key]" :disabled="disabled"
          :checked="plugins[item.key]" @change="change(item.key, $event)">
      </label>
      <p>{{ item.detail }}</p>
      <p v-if="item.key==='feishu' && plugins.feishu && !plugins.session" class="warning">整理表格行需启用「新建会话」。直接追加正文无需启用。</p>
    </section>
    <p>停用后，相关待确认步骤失效，已发出的操作无法撤回。原有规则和执行记录保留。</p>
  </div>
  <p v-else role="status">暂时无法读取插件状态，请点击右上角刷新。</p>
</template>

<style scoped>
.checklabel { gap: 7px; cursor: pointer; }
.checklabel svg { color: var(--brand-ink); }
.checklabel strong { flex: 1; }
p.warning { color: var(--warning); }
</style>
