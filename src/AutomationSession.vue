<script setup lang="ts">
import { computed } from "vue";
import { isFeishuEdit, type ActionKind, type Step } from "./automation";
import { sessionOptions, sundayToken, tableChannels, type TableChannel } from "./sessionSteps";
import AutomationMaterials from "./AutomationMaterials.vue";
import UiSelect from "./UiSelect.vue";

const props = defineProps<{ taskId: string; previous?: ActionKind; backgroundOnly?: boolean }>();
const step = defineModel<Step>({ required: true });
const fixedTable = computed(() => step.value.kind === "feishuTable" && !props.previous && step.value.via === "chrome");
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
    <p v-else>每次新建独立会话，不带入历史对话。</p>
    <label>参考日期（可选）
      <input type="date" v-model="step.target" min="1900-01-01" max="9998-12-31">
    </label>
    <p>留空时按待办截止日期计算所在周。没有截止日期时使用执行日。</p>
    <AutomationMaterials class="session-materials" v-model="step" :task-id="taskId"/>
    <p v-if="previous==='appRead'">在指令中插入「上一步.结果」可引用刚读取的控件原文，发送前需单独确认。</p>
  </template>
  <template v-else-if="isFeishuEdit(step.kind) || step.kind==='feishuTable' || step.kind==='feishuDocument'">
    <p v-if="fixedTable">固定内容填表 · 仅支持手动单步执行。使用已登录的 Chrome，无需 AI，不读取其他待办。</p>
    <p v-else-if="step.kind==='feishuTable' && previous!=='session'" class="warning">请先添加「新建 AI 会话」并紧接此步，以便按下方列名整理内容。</p>
    <label v-if="!fixedTable">写入方式
      <UiSelect class="session-select" label="写入方式" v-model="channel" :options="tableChannels"/>
    </label>
    <template v-if="channel==='chrome'">
      <p v-if="isFeishuEdit(step.kind)">使用 Mac 上已登录的 Chrome。画布表格无法核对时，请改用飞书 CLI。</p>
      <p v-else-if="step.kind==='feishuDocument'">待办清单直接操作 Chrome，无需 lark-cli。请粘贴 wiki 或 docx 纯链接。</p>
      <p v-else-if="!fixedTable">待办清单直接操作 Chrome，模型只整理内容。无需飞书 CLI。</p>
      <details>
        <summary>Mac 上的 Chrome 设置</summary>
        <p>请在 Google Chrome 的普通窗口登录飞书并核对账号。请提前打开目标页面并关闭重复标签。后台只复用唯一匹配的标签页，不会自动新开。</p>
        <p>请手动授权待办清单控制 Chrome（macOS「隐私与安全 → 自动化」），并在 Chrome 中手动开启「允许来自 Apple 事件的 JavaScript」。</p>
      </details>
    </template>
  </template>
  <template v-if="isFeishuEdit(step.kind)">
    <label>飞书链接
      <input type="url" required v-model.trim="step.url" maxlength="4096" :placeholder="channel==='chrome' ? 'wiki 或 docx 纯链接' : 'wiki、docx 或 sheets 纯链接'">
    </label>
    <label>文档内标题或工作表名（可选）
      <input v-model="step.app" maxlength="80" placeholder="留空时只匹配唯一表格">
    </label>
    <template v-if="step.kind==='feishuAddRow'">
      <label>列名
        <input v-model="step.field" placeholder="编号|状态" maxlength="512" required>
      </label>
      <label>新增内容
        <input v-model="step.text" placeholder="A-103|待处理" maxlength="2000" required>
      </label>
      <p>多列用 | 分隔，按首列查重。只写已有空行，不覆盖原记录。</p>
    </template>
    <template v-else>
      <label>查找内容（完整匹配）
        <input v-model="step.target" maxlength="200" required placeholder="例如 A-102 或订单导出">
      </label>
      <label>要修改的列名
        <input v-model="step.field" maxlength="80" required placeholder="例如状态">
      </label>
      <label>{{ step.kind==='feishuSetCell' ? '改为' : '在末尾追加' }}
        <input v-model="step.text" maxlength="1000" required placeholder="输入纯文本">
      </label>
      <p>在各数据列中查找完整的单元格内容，区分大小写。仅匹配一行时才可确认写入。</p>
    </template>
  </template>
  <template v-else-if="step.kind==='feishuDocument'">
    <label>飞书文档链接
      <input type="url" v-model.trim="step.url" placeholder="粘贴 wiki 或 docx 纯链接" required maxlength="4096">
    </label>
    <label>定位标题（可选）
      <input v-model.trim="step.app" placeholder="留空追加到文档末尾" maxlength="80">
    </label>
    <p>填写标题后，内容追加到该章节末尾。可直接输入文字，也可插入变量。</p>
    <p v-if="channel==='chrome'">无法可靠定位可编辑区域时会停止，不写入正文。</p>
    <p v-else>请先登录飞书 CLI（lark-cli），允许读取和编辑目标文档。</p>
  </template>
  <template v-else-if="step.kind==='feishuTable'">
    <label>飞书链接
      <input type="url" required v-model.trim="step.url" maxlength="4096" :placeholder="channel==='chrome' ? '飞书知识库页面的纯链接' : '知识库页面或电子表格的纯链接'">
    </label>
    <label>页面名称（可选）
      <input v-model.trim="step.target" maxlength="120" placeholder="留空使用链接指向的页面">
    </label>
    <p v-if="fixedTable">{{ sundayToken }} 按待办截止日所在周计算，未设置截止日时按执行日计算，格式为 YYYYMMDD。</p>
    <p v-else>{{ sundayToken }} 代表参考日期所在周的周日，格式为 YYYYMMDD。</p>
    <p v-if="channel==='chrome'">若入口页与目标页不同，请先打开两个页面，入口页应只有一个可见的同名链接。</p>
    <p v-else>可精确匹配当前页或直属子页。</p>
    <label>{{ channel==='chrome' ? "文档内标题" : "文档内标题或工作表名" }}
      <input v-model.trim="step.app" maxlength="80" placeholder="例如项目进展，留空定位唯一表格">
    </label>
    <p>可填任意标题。留空时只使用页面中唯一的表格或工作簿中唯一的工作表。</p>
    <label>列名（按表格顺序）
      <input required v-model.trim="columns" placeholder="项目名称|项目阶段|工作内容">
    </label>
    <label>分区名称
      <input required v-model.trim="sections" placeholder="本周工作|下周计划">
    </label>
    <p>列名和分区名分别用竖线 | 分隔。</p>
    <template v-if="fixedTable">
      <label>固定内容
        <textarea v-model="step.text" required rows="4" placeholder="本周工作|示例甲||接口联调|"/>
      </label>
      <p>每行先写分区名，再按列填写，用 | 分隔。首列必填，空列也要保留分隔符。最多 50 行，不支持公式或变量。</p>
    </template>
    <template v-if="channel==='chrome'">
      <p>核对后可填写原生 HTML 表格，包括同源内嵌表格。</p>
      <p v-if="backgroundOnly">仅使用已经打开的后台标签，遇到画布或需要前台粘贴的网格时会停止。</p>
      <p v-else>可逐格定位的无障碍网格支持分区粘贴。需启用「桌面操作」，单独确认后会激活 Chrome，向目标单元格发送粘贴事件。不会使用系统剪贴板。</p>
      <p v-if="!fixedTable && !backgroundOnly">若画布无法读取单元格，可在执行记录粘入原表，核对空行后分区复制。</p>
    </template>
    <p v-else>请先登录飞书 CLI（lark-cli），允许读取文档和编辑目标表格。</p>
  </template>
</template>

<style scoped>
p.warning { color: var(--warning); }
.session-select, input, .session-materials :deep(input:not([type=checkbox])) { min-height: 36px; }
input, .session-materials :deep(input:not([type=checkbox])) { padding-block: 4px; }
input[type=date] { width: 100%; }
</style>
