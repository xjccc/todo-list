import { isFeishuEdit, makeStep, type ActionKind, type Proposal, type Rule, type Step, type TableChannel } from "./automation";
import { validCalendarDate } from "./tasks";
export { defaultTableChannel, type TableChannel } from "./automation";

export const sessionOptions = [
  { value: "codex", label: "Codex CLI" },
  { value: "provider", label: "当前 AI 服务商" },
] as const;

export const tableChannels = [
  { value: "chrome", label: "Google Chrome（Mac）" },
  { value: "cli", label: "飞书 CLI" },
] as const;

export const sundayToken = "{{周日}}";
const weeklyField = "项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划";

export function builtinDraft(kind: "document" | "table" | "weekly" | "fixed", service: string, channel: TableChannel): Proposal {
  if (kind === "fixed") return {
    name: "固定内容填表", trigger: "manual", offsetMinutes: 0,
    steps: [{ ...makeStep("feishuTable", "chrome"), field: weeklyField }],
  };
  if (kind === "weekly") return weeklyDraft(service, channel);
  const isDocument = kind === "document";
  return {
    name: isDocument ? "追加飞书正文" : "填写飞书表格", trigger: "manual", offsetMinutes: 0,
    steps: isDocument ? [makeStep("feishuDocument", channel)]
      : [{ ...makeStep("session"), app: service }, makeStep("feishuTable", channel)],
  };
}

// This is only a starting point. Both actions and all table fields remain editable.
export function weeklyDraft(service: string, channel: TableChannel): Proposal {
  return {
    name: "整理周报并填写飞书", trigger: "manual", offsetMinutes: 0,
    steps: [
      {
        ...makeStep("session"), app: service, source: "week",
        text: "按业务成果合并同一任务的进展，分别整理本周工作与已有安排的下周计划。只写有依据的阶段和完成日期，缺少信息留空，不把勾选完成当作上线。",
      },
      {
        ...makeStep("feishuTable", channel), target: sundayToken + "-周报",
        field: weeklyField,
      },
    ],
  };
}

export function pagePreview(title: string, day?: string | null): string {
  if (!title) return "链接指向的页面";
  if (!day || !validCalendarDate(day) || day < "1900-01-01" || day > "9998-12-31") return title;
  const sunday = new Date(day + "T00:00:00Z");
  sunday.setUTCDate(sunday.getUTCDate() + (7 - sunday.getUTCDay()) % 7);
  return title.replaceAll(sundayToken, sunday.toISOString().slice(0, 10).replaceAll("-", ""));
}

export function feishuLinkKind(text: string) {
  const kind = /^https:\/\/[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.feishu\.cn\/(wiki|docx|sheets)\/[A-Za-z\d_-]{1,128}$/.exec(text)?.[1];
  return kind === "wiki" || kind === "docx" || kind === "sheets" ? kind : undefined;
}

export function feishuEditRuleIssue(rule: Rule) {
  if (!rule.steps.some(step => isFeishuEdit(step.kind))) return "";
  if (rule.steps.length !== 1 || rule.workitemId || rule.requireStatus)
    return "按内容编辑飞书表格仅支持单步操作，不能关联云效。";
  if (rule.trigger !== "manual" || rule.offsetMinutes !== 0)
    return "按内容编辑飞书表格仅支持手动执行。";
  return "";
}

function validEditText(value: string, limit: number) {
  return typeof value === "string" && !!value && value === value.trim() && Array.from(value).length <= limit
    && !/\{\{|\}\}|[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value);
}

export function feishuEditIssue(step: Step) {
  if (step.confirm !== true || (step.via !== undefined && step.via !== "chrome"))
    return "请核对飞书写入方式并开启执行前确认";
  if (step.source !== undefined || step.sourceIds !== undefined || step.material || step.projectId
    || step.typeId || step.assignee || step.pipelineId || step.repo || step.tag)
    return "飞书表格编辑包含无关参数";
  const kind = feishuLinkKind(step.url);
  if (!kind || (step.via && kind === "sheets"))
    return step.via ? "请粘贴飞书 wiki 或 docx 纯链接" : "请粘贴飞书 wiki、docx 或 sheets 纯链接";
  if (step.app !== "" && !validEditText(step.app, 80)) return "请核对标题或工作表名，最多 80 字";
  const adding = step.kind === "feishuAddRow";
  if (adding ? step.target !== "" : !validEditText(step.target, 200))
    return adding ? "新增记录不能指定已有行" : "请填写查找内容，最多 200 字";
  if (typeof step.field !== "string" || typeof step.text !== "string") return "请核对列名和内容";
  const columns = adding ? step.field.split("|") : [step.field];
  const values = adding ? step.text.split("|") : [step.text];
  if (new TextEncoder().encode(step.field).length > 512 || columns.length > 12
    || new Set(columns).size !== columns.length || columns.some(name => name.includes("|") || !validEditText(name, 80)))
    return adding ? "请填写 1 至 12 个不重复的列名，每列最多 80 字" : "请填写列名，最多 80 字";
  if (columns.length !== values.length) return "请让新增内容与列名一一对应";
  if (Array.from(step.text).length > 2000 || values.some(value => !validEditText(value, 1000)
    || /^["'=+@\-]/.test(value.normalize("NFKC").trimStart())))
    return "请填写纯文本，每格最多 1000 字，共 2000 字。不能使用公式、变量或首尾空格";
  return "";
}

function invalidLabels(line: string, limit: number) {
  const labels = line.split("|").map(item => item.trim());
  return labels.length > limit || new Set(labels).size !== labels.length
    || labels.some(item => !item || Array.from(item).length > 40);
}

function fixedRows(text: string) {
  return text.replace(/\r?\n$/, "").split(/\r?\n/).map(row => row.split("|"));
}

// Manual editing and AI draft review share this validation. No external read
// or session is needed to catch an incomplete handoff before enabling a rule.
export function sessionIssue(step: Step, previous?: ActionKind): string {
  if (isFeishuEdit(step.kind)) return feishuEditIssue(step);
  if (previous === "session" && step.text.includes("{{上一步.结果}}") && !step.confirm)
    return "使用会话结果时，请打开执行前确认";
  if ((step.kind === "feishuDocument" || step.kind === "feishuTable") && step.via !== undefined && step.via !== "chrome")
    return "请选择飞书写入方式";
  if (step.kind === "feishuDocument") {
    if (!step.confirm) return "追加正文必须单独确认";
    const body = step.text.replaceAll("\r\n", "\n");
    if (!body.trim() || Array.from(step.text).length > 2000) return "飞书正文需为 1 至 2000 个字符";
    if (body.split("\n").length > 50) return "飞书正文单次最多追加 50 段";
    if (/[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(body.replaceAll("\n", "")))
      return "飞书正文含有无效控制字符";
    if (!/^https:\/\/[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.feishu\.cn\/(?:wiki|docx)\/[A-Za-z\d_-]{1,128}$/.test(step.url))
      return "请粘贴不含参数的飞书知识库或文档链接";
    if (Array.from(step.app).length > 80 || /\{\{|\}\}|[\p{Cc}\p{Cf}]/u.test(step.app)) return "请核对定位标题，最多 80 字";
    return "";
  }
  if (step.kind !== "session" && step.kind !== "feishuTable") return "";
  if (step.confirm !== true) return "该步骤必须单独确认";
  if (step.kind === "session") {
    if (!sessionOptions.some(option => option.value === step.app)) return "请选择会话服务";
    if (step.target && (!validCalendarDate(step.target) || step.target < "1900-01-01" || step.target > "9998-12-31"))
      return "日期需为 1900 至 9998 年的有效日期";
    if (step.field.includes("{{")) return "待办关键词不支持变量";
    if (Array.from(step.field).length > 64) return "待办关键词最多 64 字";
    if (step.source !== undefined && step.source !== "week") return "请重新选择待办资料来源";
    if (step.sourceIds && !(step.source || step.field)) return "请重新选择待办范围";
    if (step.sourceIds && (step.sourceIds.length > 100 || new Set(step.sourceIds).size !== step.sourceIds.length))
      return "最多勾选 100 条不同待办";
    if (step.material && (!step.material.trim() || Array.from(step.material).length > 2000 || /\{\{|\}\}/.test(step.material)))
      return "补充资料限 2000 字，不支持空白或变量";
    if (!step.text.trim()) return "请填写会话指令";
    return "";
  }
  if (step.text) {
    if (previous || step.via !== "chrome") return "固定内容填表仅支持单步 Chrome 操作";
    if (step.text.includes("{{")) return "固定填表内容不支持变量";
    if (new TextEncoder().encode(step.text).length > 8000) return "固定填表内容最多 8000 字节";
  } else if (previous !== "session") return "填写飞书表格的上一步必须为「新建 AI 会话」";
  if (step.via === "chrome" && feishuLinkKind(step.url) !== "wiki")
    return "Chrome 需要不含参数的飞书知识库页面链接";
  if (!/^https:\/\/[a-z\d-]{1,128}\.feishu\.cn\/(?:wiki|sheets)\/[A-Za-z\d_-]{1,128}$/.test(step.url))
    return "请粘贴不含参数的飞书知识库或电子表格链接";
  if (step.app.trim() !== step.app || step.app.includes("{{") || Array.from(step.app).length > 80) return "请核对文档内的标题或工作表名，最多 80 字";
  if (Array.from(step.target).length > 120 || /\{\{|\}\}/.test(step.target.replaceAll(sundayToken, "")))
    return "页面名称最多 120 字，仅支持周日变量";
  if (new TextEncoder().encode(step.field).length > 512) return "请缩短列名和分区名，总长不超过 512 字节";
  const lines = step.field.split("\n");
  if (lines.length !== 2 || invalidLabels(lines[0], 12) || invalidLabels(lines[1], 8))
    return "请填写 1–12 列和 1–8 个分区。各组内名称不能重复，每项最多 40 字";
  if (step.text) {
    const rows = fixedRows(step.text);
    const width = lines[0].split("|").length;
    const sections = lines[1].split("|").map(name => name.trim());
    if (rows.length > 50) return "固定填表内容最多 50 行";
    const keys = new Set<string>();
    for (const [index, [section, ...cells]] of rows.entries()) {
      if (!sections.includes(section) || cells.length !== width || !cells[0])
        return "第 " + (index + 1) + " 行请填写分区名和 " + width + " 列内容，首列不能为空";
      if (cells.some(cell => cell !== cell.trim() || Array.from(cell).length > 1000
        || /^[=+@＝＋＠－-]|[\p{Cc}\u200b\u2028-\u202e\u2066-\u2069\ufeff]/u.test(cell)))
        return "第 " + (index + 1) + " 行请使用不含公式、控制字符和首尾空格的纯文本，每格最多 1000 字";
      const key = section + "|" + cells[0];
      if (keys.has(key)) return "第 " + (index + 1) + " 行的首列项目名在同一分区内重复";
      keys.add(key);
    }
  }
  return "";
}

export interface SectionCopy {
  section: string;
  count: number;
  text: string;
}

// Match the writer's plain-text limits. In addition, a leading quote can turn
// a TSV field into a quoted range and change where subsequent columns land.
function safeCell(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value && Array.from(value).length <= 1000
    && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)
    && !/^["'=+@\-]/.test(value.normalize("NFKC").trimStart());
}

// Number within each section. Keep the original indexes across empty columns.
export function fixedCellRows(rule: Rule) {
  const [step] = rule.steps;
  if (!rule.taskId || rule.trigger !== "manual" || rule.offsetMinutes !== 0 || rule.workitemId || rule.requireStatus
    || rule.steps.length !== 1 || step.kind !== "feishuTable" || !step.text
    || ![step.text, step.field, step.url, step.app, step.target].every(value => typeof value === "string")
    || sessionIssue(step)) return [];
  const [columns, sections] = step.field.split("\n").map(line => line.split("|").map(name => name.trim()));
  const groups = new Map<string, string[][]>(sections.map(section => [section, []]));
  for (const [section, ...cells] of fixedRows(step.text)) {
    const group = groups.get(section);
    if (!group || !cells.every(safeCell)) return [];
    group.push(cells);
  }
  return Array.from(groups).flatMap(([section, rows]) => rows.map((values, index) => ({
    label: section + " · 第 " + (index + 1) + " 行",
    cells: values.flatMap((text, i) => text ? [{ label: "第 " + (i + 1) + " 列 · " + columns[i], text }] : []),
  })));
}

// Only the current session's own output can become clipboard data. Reject the
// whole result on a bad row rather than silently dropping or shifting cells.
export function sectionCopies(output: string, layout: string): SectionCopy[] {
  if (typeof layout !== "string" || typeof output !== "string" || output.length > 65536) return [];
  const parts = layout.split("\n");
  if (parts.length !== 2 || invalidLabels(parts[0], 12) || invalidLabels(parts[1], 8)) return [];
  const width = parts[0].split("|").length;
  const groups = new Map(parts[1].split("|").map(label => [label.trim(), new Map<string, string>()]));
  let rows: unknown;
  try { rows = JSON.parse(output); } catch { return []; }
  if (!Array.isArray(rows) || !rows.length || rows.length > 50) return [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== width + 1 || !row.every(safeCell)) return [];
    const [section, ...cells] = row;
    const group = groups.get(section);
    if (!group || !cells[0] || group.has(cells[0])) return [];
    group.set(cells[0], cells.join("\t"));
  }
  return Array.from(groups, ([section, lines]) => ({
    section, count: lines.size, text: Array.from(lines.values()).join("\n"),
  })).filter(group => group.count > 0);
}
