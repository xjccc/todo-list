import { actions, makeRule, makeStep, textLabel, triggers, type ActionKind, type Rule, type Step } from "./automation";
import { desktopStep } from "./desktopSteps";

const format = "todo-list-template";
const maxLength = 65536;
const variable = /^\{\{(?:待办\.标题|待办\.截止时间|云效\.编号|云效\.标题|云效\.状态|上一步\.结果)\}\}$/;
// A second check for free text, not a substitute for showing the exact export.
const privateText = /:\/\/|www\.|@|密码|口令|密钥|令牌|验证码|私钥|token|secret|password|bearer\s|api[ _-]?key|ghp_|cookie|\bsk-|[a-z0-9]{24}/i;

type PortableStep = Pick<Step, "kind"> & Partial<Pick<Step, "app" | "target" | "field" | "text" | "via" | "source">>;
type Link = "item" | "status";
export interface Transfer {
  name: string;
  trigger: Rule["trigger"];
  offsetMinutes: number;
  link?: Link;
  steps: Step[];
}

function fields(kind: ActionKind) {
  const spec = desktopStep(kind);
  const keys = ["kind"];
  if (textLabel(kind)) keys.push("text");
  if (kind === "session") keys.push("app", "source");
  if (kind === "feishuTable") keys.push("via", "field", "target");
  if (kind === "fill") keys.push("field");
  if (spec && spec.target !== "system") keys.push("app");
  if (spec?.target === "control") keys.push("target");
  return keys;
}

function portable(step: Step, withText: boolean): PortableStep {
  const out: PortableStep = { kind: step.kind };
  const keys = fields(step.kind);
  if (step.kind === "session") {
    out.app = step.app;
    // Only a rolling, unfiltered week has the same meaning on another device.
    if (step.source === "week" && !step.target && !step.sourceIds && !step.field) out.source = "week";
  }
  if (step.kind === "feishuTable" && step.via) out.via = step.via;
  if (keys.includes("text") && variable.test(step.text)) out.text = step.text;
  if (withText) {
    for (const key of ["text", "field", "app", "target"] as const) {
      if (keys.includes(key) && step[key]) out[key] = step[key];
    }
  }
  return out;
}

export function exportTemplate(rule: Rule, withText: boolean) {
  const content = JSON.stringify({
    format, version: 1,
    name: withText ? rule.name : rule.steps.map(step => actions[step.kind]).join(" → ").slice(0, 80).trim(),
    trigger: rule.trigger, offsetMinutes: rule.offsetMinutes,
    link: rule.requireStatus ? "status" : rule.workitemId ? "item" : undefined,
    steps: rule.steps.map(step => portable(step, withText)),
  }, null, 2);
  parseTemplate(content);
  return content;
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
  checkKeys(value, fields(kind));
  const step = makeStep(kind);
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
  if (value.via !== undefined) {
    if (value.via !== "chrome") throw Error("无法识别表格写入方式。");
    step.via = value.via;
  }
  if (value.target !== undefined) step.target = label(value.target, kind === "feishuTable" ? 120 : 160);
  if (value.field !== undefined) {
    const table = kind === "feishuTable";
    step.field = label(value.field, table ? 512 : 128, table);
    if (table && step.field.split("\n").length !== 2) throw Error("请核对表格列和分区。");
  }
  return step;
}

export function parseTemplate(content: string): Transfer {
  if (content.length > maxLength) throw Error("模板内容过长，请检查是否粘贴了多个模板。");
  let value: unknown;
  try { value = JSON.parse(content); }
  catch { throw Error("请粘贴完整的待办操作模板。"); }
  if (!record(value) || value.format !== format || value.version !== 1) throw Error("模板格式或版本不支持。");
  checkKeys(value, ["format", "version", "name", "trigger", "offsetMinutes", "link", "steps"]);
  const { trigger, offsetMinutes, link } = value;
  if (!isTrigger(trigger) || typeof offsetMinutes !== "number" || !Number.isInteger(offsetMinutes)
    || Math.abs(offsetMinutes) > 10080 || ((trigger === "complete" || trigger === "manual") && offsetMinutes !== 0))
    throw Error("请核对模板触发时间。");
  if (link !== undefined && link !== "item" && link !== "status") throw Error("请核对云效关联条件。");
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > 8) throw Error("模板需有 1 至 8 步。");
  const steps = value.steps.map(readStep);
  for (const [i, step] of steps.entries()) {
    if (step.kind === "feishuTable" && steps[i-1]?.kind !== "session") throw Error("填写飞书表格前需先新建会话。");
    if (step.kind === "finish" && (link !== "status" || trigger === "complete" || i + 1 !== steps.length))
      throw Error("完成待办需放在末步，并指定云效状态与有效触发方式。");
  }
  return { name: label(value.name, 80), trigger, offsetMinutes, steps, link };
}

export function newTemplate(data: Transfer, item: string, status: string): Rule {
  const { name, trigger, offsetMinutes, steps, link } = data;
  return {
    ...makeRule(null), name, trigger, offsetMinutes, steps,
    workitemId: link ? item : "", requireStatus: link === "status" ? status : "",
  };
}
