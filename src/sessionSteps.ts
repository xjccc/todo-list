import { makeStep, type ActionKind, type Proposal, type Step } from "./automation";
import { validCalendarDate } from "./tasks";

export const sessionOptions = [
  { value: "codex", label: "Codex CLI" },
  { value: "provider", label: "当前 AI 服务商" },
] as const;

export const tableChannels = [
  { value: "chrome", label: "Google Chrome（Mac）" },
  { value: "cli", label: "飞书 CLI" },
] as const;
export type TableChannel = typeof tableChannels[number]["value"];

export const sundayToken = "{{周日}}";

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
        ...makeStep("feishuTable"), ...(channel === "chrome" ? { via: channel } : {}), target: sundayToken + "-周报",
        field: "项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划",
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

function invalidLabels(line: string, limit: number) {
  const labels = line.split("|").map(item => item.trim());
  return labels.length > limit || new Set(labels).size !== labels.length
    || labels.some(item => !item || Array.from(item).length > 40);
}

// Manual editing and AI draft review share this validation. No external read
// or session is needed to catch an incomplete handoff before enabling a rule.
export function sessionIssue(step: Step, previous?: ActionKind): string {
  if (previous === "session" && step.text.includes("{{上一步.结果}}") && !step.confirm)
    return "使用会话结果时，请打开执行前确认";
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
  if (previous !== "session") return "填写飞书表格的上一步必须为「新建 AI 会话」";
  if (step.via !== undefined && step.via !== "chrome") return "请选择飞书写入方式";
  if (step.via === "chrome" && !/^https:\/\/[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.feishu\.cn\/wiki\/[A-Za-z\d_-]{1,128}$/.test(step.url))
    return "Chrome 需要不含参数的飞书知识库页面链接";
  if (!/^https:\/\/[a-z\d-]{1,128}\.feishu\.cn\/(?:wiki|sheets)\/[A-Za-z\d_-]{1,128}$/.test(step.url))
    return "请粘贴不含参数的飞书知识库或电子表格链接";
  if (!step.app.trim() || Array.from(step.app).length > 80) return "请填写文档内的标题或工作表名，最多 80 字";
  if (Array.from(step.target).length > 120 || /\{\{|\}\}/.test(step.target.replaceAll(sundayToken, "")))
    return "页面名称最多 120 字，仅支持周日变量";
  if (new TextEncoder().encode(step.field).length > 512) return "请缩短列名和分区名，总长不超过 512 字节";
  const lines = step.field.split("\n");
  if (lines.length !== 2 || invalidLabels(lines[0], 12) || invalidLabels(lines[1], 8))
    return "请填写 1–12 列和 1–8 个分区。各组内名称不能重复，每项最多 40 字";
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
