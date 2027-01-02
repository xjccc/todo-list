import { actions, backgroundIssue, isFeishuEdit, makeRule, makeStep, textLabel, triggers, yunxiaoEditFieldLabel, yunxiaoEditIssue,
  type ActionKind, type Rule, type Step } from "./automation";
import { browserActionLabel } from "./browserTask";
import { desktopStep } from "./desktopSteps";

const format = "todo-list-template";
const maxLength = 65536;
const variable = /^\{\{(?:待办\.标题|待办\.截止时间|云效\.编号|云效\.标题|云效\.状态|上一步\.结果)\}\}$/;
// A second check for free text, not a substitute for showing the exact export.
const privateText = /:\/\/|www\.|@|密码|口令|密钥|令牌|验证码|私钥|token|secret|password|bearer\s|api[ _-]?key|ghp_|cookie|\bsk-|[a-z0-9]{24}/i;

type PortableStep = Pick<Step, "kind"> & Partial<Pick<Step, "app" | "target" | "field" | "text" | "via" | "source">>;
type Link = "item" | "status";
export interface Transfer {
  backgroundOnly?: boolean;
  name: string;
  trigger: Rule["trigger"];
  offsetMinutes: number;
  link?: Link;
  steps: Step[];
}

function fields(kind: ActionKind) {
  const spec = desktopStep(kind);
  const keys = ["kind"];
  if (kind === "browser") return [...keys, "field"];
  if (kind === "yunxiaoEdit") return [...keys, "field", "text", "target", "via"];
  if (textLabel(kind)) keys.push("text");
  if (kind === "session") keys.push("app", "source");
  if (kind === "feishuTable" || kind === "feishuDocument") keys.push("via");
  if (kind === "feishuTable") keys.push("field", "target");
  if (kind === "fill") keys.push("field");
  if (spec && spec.target !== "system") keys.push("app");
  if (spec?.target === "control") keys.push("target");
  return keys;
}

function portable(step: Step, withText: boolean): PortableStep {
  // A website or text copied to another computer could target another account.
  if (step.kind === "browser") return { kind: step.kind, field: step.field };
  const out: PortableStep = { kind: step.kind };
  const keys = fields(step.kind);
  if (step.kind === "yunxiaoEdit") out.field = step.field;
  if (step.kind === "session") {
    out.app = step.app;
    // Only a rolling, unfiltered week has the same meaning on another device.
    if (step.source === "week" && !step.target && !step.sourceIds && !step.field) out.source = "week";
  }
  if (keys.includes("via") && step.via) out.via = step.via;
  if (step.kind !== "yunxiaoEdit" && keys.includes("text") && variable.test(step.text)) out.text = step.text;
  if (withText) {
    for (const key of ["text", "field", "app", "target"] as const) {
      if (keys.includes(key) && step[key]) out[key] = step[key];
    }
  }
  return out;
}

export function prepareTemplate(rule: Rule, withText: boolean) {
  if (rule.steps.some(step => isFeishuEdit(step.kind)))
    throw Error("按内容编辑飞书表格仅限本机手动执行，不能复制为共享模板。");
  if (rule.steps.some(step => step.kind === "feishuTable" && step.text))
    throw Error("固定内容填表仅供本机手动使用，不能复制为共享模板。");
  const browser = rule.steps.some(step => step.kind === "browser");
  if (browser && !rule.backgroundOnly) throw Error("后台网页模板需要开启「仅后台操作」。");
  const content = JSON.stringify({
    format, version: 1, ...(rule.backgroundOnly && { backgroundOnly: true }),
    name: withText && !browser ? rule.name : rule.steps.map(step => actions[step.kind]).join(" → ").slice(0, 80).trim(),
    trigger: rule.trigger, offsetMinutes: rule.offsetMinutes,
    link: rule.requireStatus ? "status" : rule.workitemId ? "item" : undefined,
    steps: rule.steps.map(step => portable(step, withText)),
  }, null, 2);
  return { content, plan: parseTemplate(content) };
}

export function exportTemplate(rule: Rule, withText: boolean) {
  return prepareTemplate(rule, withText).content;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function checkKeys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key)))
    throw Error("模板包含不支持的字段，请使用「复制模板」重新生成。");
}
function label(value: unknown, limit: number, multiline = false) {
  if (typeof value !== "string" || !value.trim() || value.length > limit
    || /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(multiline ? value.replaceAll("\n", "") : value))
    throw Error("模板文字为空、过长或含有异常字符。");
  if (privateText.test(value.normalize("NFKC")))
    throw Error("文字可能包含网址或敏感信息。请只分享结构，或先移除相关文字。");
  return value;
}
function isAction(value: unknown): value is ActionKind {
  return typeof value === "string" && Object.hasOwn(actions, value);
}
function isTrigger(value: unknown): value is Rule["trigger"] {
  return typeof value === "string" && Object.hasOwn(triggers, value);
}
function readStep(value: unknown): Step {
  if (!record(value) || !isAction(value.kind)) throw Error("无法识别操作类型，请检查模板版本。");
  const kind = value.kind;
  if (isFeishuEdit(kind)) throw Error("按内容编辑飞书表格的操作不支持导入。");
  checkKeys(value, fields(kind));
  if (value.via !== undefined && value.via !== "chrome") throw Error("无法识别写入方式。");
  // An omitted channel in a shared template always means CLI, even on a Mac.
  const step = makeStep(kind, value.via ?? "cli");
  step.confirm = true;
  step.text = value.text === undefined ? "" : label(value.text, 2000, true);
  if (kind === "session") {
    if (value.app !== "codex" && value.app !== "provider") throw Error("无法识别会话服务。");
    step.app = value.app;
    if (value.source !== undefined) {
      if (value.source !== "week") throw Error("无法识别待办范围。");
      step.source = value.source;
    }
  } else if (value.app !== undefined) step.app = label(value.app, 128);
  if (value.target !== undefined) step.target = label(value.target, kind === "feishuTable" ? 120 : 160);
  if (value.field !== undefined) {
    const table = kind === "feishuTable";
    step.field = label(value.field, table ? 512 : 128, table);
    if (table && step.field.split("\n").length !== 2) throw Error("请核对表格列和分区。");
  }
  if (kind === "browser" && (value.field === undefined || !browserActionLabel(step.field)))
    throw Error("无法识别浏览器操作。");
  if (kind === "yunxiaoEdit") {
    if (value.field === undefined) throw Error("请选择云效字段。");
    const issue = yunxiaoEditIssue(step, true);
    if (issue) throw Error(issue);
  }
  return step;
}

export function parseTemplate(content: string): Transfer {
  if (content.length > maxLength) throw Error("模板内容过长，请检查是否粘贴了多个模板。");
  let value: unknown;
  try { value = JSON.parse(content); }
  catch { throw Error("请粘贴完整的待办操作模板，或输入 2000 字以内的操作描述。"); }
  if (!record(value) || value.format !== format || value.version !== 1) throw Error("模板格式或版本不支持。");
  checkKeys(value, ["format", "version", "name", "trigger", "offsetMinutes", "link", "steps", "backgroundOnly"]);
  if (value.backgroundOnly !== undefined && value.backgroundOnly !== true) throw Error("无法识别模板的后台执行设置。");
  const { trigger, offsetMinutes, link } = value;
  if (!isTrigger(trigger) || typeof offsetMinutes !== "number" || !Number.isInteger(offsetMinutes)
    || Math.abs(offsetMinutes) > 10080 || ((trigger === "complete" || trigger === "manual") && offsetMinutes !== 0))
    throw Error("请核对模板触发时间。");
  if (link !== undefined && link !== "item" && link !== "status") throw Error("请核对云效关联条件。");
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > 8) throw Error("模板需有 1 至 8 步。");
  const steps = value.steps.map(readStep);
  for (const [i, step] of steps.entries()) {
    if (step.kind === "browser" && value.backgroundOnly !== true) throw Error("后台网页模板必须启用「仅后台操作」。");
    if (step.kind === "yunxiaoEdit" && trigger !== "manual") throw Error("云效编辑仅支持手动执行。");
    if (step.kind === "feishuTable" && steps[i-1]?.kind !== "session") throw Error("填写飞书表格前需先新建会话。");
    if (step.kind === "finish" && (link !== "status" || trigger === "complete" || i + 1 !== steps.length))
      throw Error("完成待办需放在末步，并指定云效状态与有效触发方式。");
  }
  if (value.backgroundOnly && backgroundIssue(steps)) throw Error("模板含有无法仅在后台执行的步骤。");
  return { name: label(value.name, 80), trigger, offsetMinutes, steps, link, ...(value.backgroundOnly && { backgroundOnly: true }) };
}

export function newTemplate(data: Transfer, item: string, status: string): Rule {
  const { name, trigger, offsetMinutes, steps, link } = data;
  return {
    ...makeRule(null), name, trigger, offsetMinutes, steps,
    workitemId: link ? item : "", requireStatus: link === "status" ? status : "",
  };
}

// Keep damaged templates on the strict import path, even when JSON parsing fails.
export function isTemplateDescription(content: string) {
  if (content.length > 2000 || !content.trim()) return false;
  const text = content.normalize("NFKC")
    .replace(/\[([^\[\]\n]+)\]\((https:\/\/[^\s()]+)\)/gi, "$1 $2")
    .replace(/\{\{[^{}]*\}\}/g,
      token => variable.test(token) || token === "{{周日}}" ? "变量" : token);
  return /\p{L}/u.test(text)
    && !/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(text.replace(/[\r\n]/g, ""))
    && !/[{}\[\]]|```|^\s*["'`<]|todo-list-template/i.test(text)
    && !/^\s*(?:null|true|false)\s*$/i.test(text)
    && !/["']\s*:|\b(?:format|version|name|steps|kind|trigger|offsetMinutes)\s*[:=]/i.test(text);
}

// Use only the checked, portable step so omissions match the actual clipboard data.
export function summarizeStep(step: Step) {
  const { kind } = step;
  let title: string = actions[kind];
  const details: string[] = [];
  const missing: string[] = [];
  function field(name: string, value: string) {
    if (value) details.push(name + " · " + value);
    else missing.push(name);
  }
  const spec = desktopStep(kind);
  if (spec && spec.target !== "system") field("应用", step.app);
  if (spec?.target === "control") field("控件名称", step.target);
  if (spec?.target === "notification") missing.push("通知标题");
  if (kind === "openUrl" || kind === "fill") missing.push("网页地址");
  if (kind === "fill") field("表单字段", step.field);
  if (kind === "browser") {
    title = "Chrome 后台网页 · " + browserActionLabel(step.field);
    missing.push("网页地址");
    if (step.field === "click" || step.field === "fill") missing.push("控件名称");
    if (step.field === "fill") missing.push("预填内容");
    if (step.field === "search") missing.push("搜索词");
  }
  if (kind === "yunxiaoEdit") {
    title = "通过 Chrome 编辑云效工作项 · " + yunxiaoEditFieldLabel(step.field);
    missing.push("云效需求、任务或缺陷链接");
    if (step.field === "effort") field("工时登记日", step.target);
    field("字段值", step.text);
  }
  if (kind === "createWorkitem") missing.push("项目 ID", "工作项类型 ID", "负责人用户 ID");
  if (kind === "pipeline") missing.push("流水线 ID", "代码库地址", "发布标签");
  if (kind === "session") {
    title = step.app === "codex" ? "用 Codex CLI 新建会话" : "用当前 AI 服务商新建会话";
    details.push(step.source === "week" ? "按周选取本机待办" : "不自动选取待办，可自行补充资料");
  }
  if (kind === "feishuDocument") {
    title = step.via === "chrome" ? "通过 Chrome 追加飞书正文" : "通过飞书 CLI 追加飞书正文";
    missing.push("飞书文档链接（请重新核对追加位置）");
  }
  if (kind === "feishuTable") {
    const chrome = step.via === "chrome";
    title = chrome ? "通过 Chrome 填写飞书表格" : "通过飞书 CLI 填写表格";
    missing.push("飞书链接");
    details.push("定位标题可选，留空时须有唯一表格");
    if (step.target) field("页面名称", step.target);
    const [columns, sections] = step.field.split("\n");
    field("列名", columns);
    field("分区名称", sections ?? "");
  }
  const label = textLabel(kind);
  if (label) field(label, step.text);
  return { title, details, missing };
}
