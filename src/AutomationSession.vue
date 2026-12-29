<script setup lang="ts">
import { computed } from "vue";
import type { ActionKind, Step } from "./automation";
import { sessionOptions, sundayToken, tableChannels, type TableChannel } from "./sessionSteps";
import AutomationMaterials from "./AutomationMaterials.vue";
import UiSelect from "./UiSelect.vue";

defineProps<{ taskId: string; previous?: ActionKind }>();
const step = defineModel<Step>({ required: true });
const channel = computed<TableChannel>({
  get: () => step.value.via ?? "cli",
  set: value => {
    if (value === "chrome") step.value.via = value;
    else delete step.value.via;
  },
});
const columns = computed({
  get: () => step.value.field.split("\n")[0],
  set: value => { step.value.field = value + "\n" + sections.value; },
});
const sections = computed({
  get: () => step.value.field.split("\n")[1] ?? "",
  set: value => { step.value.field = columns.value + "\n" + value; },
});
</script>

<template>
  <template v-if="step.kind==='session'">
    <label>会话服务
      <UiSelect class="session-select" label="会话服务" v-model="step.app" :options="sessionOptions"/>
    </label>
    <p v-if="step.app==='codex'">请先安装并登录 Codex CLI。后台新建独立会话，不打开对话窗口。</p>
    <p v-else>使用「设置 → AI 助手」中启用的服务商和模型。每次重新开始，不带入历史对话。</p>
    <label>参考日期（可选）
      <input type="date" v-model="step.target" min="1900-01-01" max="9998-12-31">
    </label>
    <p>留空时按待办截止日期计算所在周。没有截止日期时使用执行日。</p>
    <AutomationMaterials class="session-materials" v-model="step" :task-id="taskId"/>
    <p v-if="previous==='appRead'">在指令中插入「上一步.结果」可引用刚读取的控件原文，发送前需单独确认。</p>
  </template>
  <template v-else-if="step.kind==='feishuTable'">
    <p v-if="previous!=='session'" class="warning">请先添加「新建 AI 会话」并紧接此步，以便按下方列名整理内容。</p>
    <label>写入方式
      <UiSelect class="session-select" label="写入方式" v-model="channel" :options="tableChannels"/>
    </label>
    <template v-if="channel==='chrome'">
      <p>待办清单直接操作 Chrome，模型只整理内容。无需飞书 CLI。</p>
      <details>
        <summary>Mac 上的 Chrome 设置</summary>
        <p>请在 Google Chrome 的普通窗口登录飞书并核对账号。待办优先复用唯一匹配的标签，只有一个普通窗口时才会新开标签。请关闭隐身窗口。</p>
        <p>请手动授权待办清单控制 Chrome（macOS「隐私与安全 → 自动化」），并在 Chrome 中手动开启「允许来自 Apple 事件的 JavaScript」。</p>
      </details>
    </template>
    <label>飞书链接
      <input type="url" required v-model.trim="step.url" maxlength="4096" :placeholder="channel==='chrome' ? '飞书知识库页面的纯链接' : '知识库页面或电子表格的纯链接'">
    </label>
    <label>页面名称（可选）
      <input v-model.trim="step.target" maxlength="120" placeholder="留空使用链接指向的页面">
    </label>
    <p>{{ sundayToken }} 代表参考日期所在周的周日，格式为 YYYYMMDD。</p>
    <p v-if="channel==='chrome'">若链接不是目标页，入口页上须有且仅有一个可见的同名链接。</p>
    <p v-else>可精确匹配当前页或直属子页。</p>
    <label>{{ channel==='chrome' ? "文档内标题" : "文档内标题或工作表名" }}
      <input required v-model.trim="step.app" maxlength="80" placeholder="例如姓名，须与目标完全一致">
    </label>
    <label>列名（按表格顺序）
      <input required v-model.trim="columns" placeholder="项目名称|项目阶段|工作内容">
    </label>
    <label>分区名称
      <input required v-model.trim="sections" placeholder="本周工作|下周计划">
    </label>
    <p>列名和分区名分别用竖线 | 分隔。</p>
    <template v-if="channel==='chrome'">
      <p>核对后可填写原生 HTML 表格，包括同源内嵌表格。</p>
      <p>可逐格定位的无障碍网格支持分区粘贴。需启用「桌面操作」，单独确认后会激活 Chrome，向目标单元格发送粘贴事件。不会使用系统剪贴板。</p>
      <p>若画布无法读取单元格，可在执行记录粘入原表，核对空行后分区复制。</p>
    </template>
    <p v-else>请先登录飞书 CLI（lark-cli），允许读取文档和编辑目标表格。</p>
  </template>
</template>

<style scoped>
p.warning { color: var(--warning); }
.session-select, input, .session-materials :deep(input:not([type=checkbox])) { min-height: 36px; }
input, .session-materials :deep(input:not([type=checkbox])) { padding-block: 4px; }
input[type=date] {
  width: 100%;
  min-width: 0;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
/* 保留原生日历，消除 WebKit 默认的日期文本缩进。 */
input[type=date]::-webkit-date-and-time-value { text-align: left; margin: 0; }
input[type=date]::-webkit-datetime-edit { padding: 0; }
input[type=date]::-webkit-calendar-picker-indicator {
  width: 15px;
  height: 15px;
  padding: 5px;
  margin: -5px;
}
</style>
