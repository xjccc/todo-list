import { invoke } from "@tauri-apps/api/core";
import type { AiConfig } from "./assistant";
import { operationId, validCalendarDate, wallMinutes, type Task } from "./tasks";

import { desktopLabels, desktopStep, isDesktop, type DesktopKind } from "./desktopSteps";
import { isBugLink, isYunxiaoEditUrl, type BugLink } from "./yunxiao";
export { isDesktop, type DesktopKind };

export const actions = {
  openUrl: "打开网页", browser: "Chrome 后台网页", fill: "Chrome 预填表单", ...desktopLabels,
  draft: "个人微信草稿",
  wecom: "通知企微群", webhook: "调用 Webhook", ai: "AI 生成内容",
  session: "新建 AI 会话", feishuTable: "填写飞书表格", feishuDocument: "追加飞书正文", yunxiaoEdit: "编辑云效工作项",
  feishuSetCell: "修改飞书单元格", feishuAppendCell: "追加飞书单元格内容", feishuAddRow: "新增飞书表格记录",
  createWorkitem: "云效创建并指派", pipeline: "云效发布流水线", finish: "按云效状态完成待办",
} as const;
export type ActionKind = keyof typeof actions;
export type FeishuEditKind = "feishuSetCell" | "feishuAppendCell" | "feishuAddRow";
export function isFeishuEdit(kind: ActionKind): kind is FeishuEditKind {
  return kind === "feishuSetCell" || kind === "feishuAppendCell" || kind === "feishuAddRow";
}

const textLabels: Partial<Record<ActionKind, string>> = {
  feishuDocument: "追加内容", draft: "微信草稿", wecom: "通知内容", webhook: "消息正文", ai: "AI 提示词", session: "会话指令",
  createWorkitem: "工作项标题", fill: "填写内容",
};
export function textLabel(kind: ActionKind) {
  return desktopStep(kind)?.parameter?.label ?? textLabels[kind];
}

export interface Step {
  kind: ActionKind;
  via?: "chrome";
  source?: "week";
  sourceIds?: string[];
  material?: string;
  confirm: boolean;
  text: string;
  url: string;
  field: string;
  app: string;
  target: string;
  projectId: string;
  typeId: string;
  assignee: string;
  pipelineId: string;
  repo: string;
  tag: string;
}
export const triggers = { due: "截止时", followUp: "跟进时", complete: "完成时", manual: "手动执行" } as const;
export interface Rule {
  backgroundOnly?: boolean;
  id: string;
  taskId: string;
  name: string;
  enabled: boolean;
  trigger: keyof typeof triggers;
  offsetMinutes: number;
  workitemId: string;
  requireStatus: string;
  steps: Step[];
}
export type Proposal = Pick<Rule, "name" | "trigger" | "offsetMinutes" | "steps">;
export interface DesktopChoice { name: string; identifier: string }
export interface DesktopInfo { available: boolean; detail: string; apps: string[]; choices?: DesktopChoice[] }
export interface DesktopCheck {
  ready: boolean;
  app: string;
  detail: string;
  choices: DesktopChoice[];
  targets?: string[];
  deferred?: boolean;
}
export interface DesktopPermission {
  state: "granted" | "denied" | "unknown" | "unavailable" | "notRequired";
  detail: string;
}
export const statuses = {
  queued: "待处理", approved: "已确认",
  pending: "待确认", running: "执行中", succeeded: "执行成功", failed: "执行失败",
  unknown: "结果待核对", skipped: "已跳过", cancelled: "已取消", watching: "跟踪中",
} as const;
interface FlowOffer { token: string; steps: string[] }
export type ApprovalAction = "skip" | "step" | "flow";
export type InputMode = "foreground" | "backgroundOnly";
export interface Run {
  id: number;
  groupId?: number;
  stopped?: boolean;
  ruleId: string;
  taskId: string;
  name: string;
  scheduledAt: string;
  status: keyof typeof statuses;
  stepIndex: number;
  detail: string;
  permissionDenied: boolean;
  reason?: string;
  canResume?: boolean;
  loginRequired?: boolean;
  canReconcile?: boolean;
  requiresForeground?: boolean;
  foregroundAvailable?: boolean;
  backgroundOnlyAvailable?: boolean;
  flowOffer?: FlowOffer | null;
  waitingForFocus?: boolean;
  output: string;
}
export interface AutomationState { rules: Rule[]; runs: Run[]; links?: BugLink[]; linkIssue?: boolean }
export interface Profile {
  organizationId: string;
  hasToken: boolean;
  hasWecom: boolean;
  hasWebhook: boolean;
  revision: string;
}
export interface Workitem { id: string; number: string; title: string; status: string }
export interface Credentials {
  organizationId: string;
  token: string | null;
  wecom: string | null;
  webhook: string | null;
  expectedRevision: string;
}

// Never infer a wider approval from a saved rule or from the text of a card.
function validOffer(value: unknown, index: number): value is FlowOffer {
  if (!value || typeof value !== "object" || !Number.isInteger(index) || index < 0
    || !("token" in value) || typeof value.token !== "string" || !/^[0-9a-f]{32}$/.test(value.token)
    || !("steps" in value) || !Array.isArray(value.steps)
    || value.steps.length < 2 || index + value.steps.length > 8) return false;
  return Array.from(value.steps).every((line: unknown, i) => {
    const prefix = "第 " + (index + i + 1) + " 步 · ";
    return typeof line === "string" && line.startsWith(prefix) && !!line.slice(prefix.length).trim()
      && !/[\p{Cc}\u2028\u2029]/u.test(line) && line.length <= 256;
  });
}

export const automation = {
  async list() {
    const result = await invoke<AutomationState>("automation_list");
    if (result.links != null) {
      const links = Array.isArray(result.links) ? result.links.filter(isBugLink) : [];
      result.linkIssue = !Array.isArray(result.links) || links.length !== result.links.length;
      result.links = links;
    }
    const rules = new Map(result.rules.map(rule => [rule.id, rule]));
    for (const run of result.runs) {
      const rule = rules.get(run.ruleId);
      if (typeof run.reason !== "string" || !run.reason.trim()) delete run.reason;
      const bound = rule?.enabled === true && !!rule.taskId && rule.taskId === run.taskId
        && Number.isSafeInteger(run.id) && run.id > 0 && Number.isInteger(run.stepIndex) && run.stepIndex >= 0
        && !!rule.steps[run.stepIndex] && typeof run.detail === "string" && !!run.detail.trim() && !run.waitingForFocus;
      if (!bound || run.status !== "failed" || run.canResume !== true) delete run.canResume;
      if (run.loginRequired === true) {
        const step = rule?.steps[run.stepIndex];
        if (!run.canResume || rule?.trigger !== "manual" || rule.offsetMinutes !== 0
          || step?.kind !== "yunxiaoEdit" || yunxiaoEditIssue(step)) {
          delete run.loginRequired;
          delete run.canResume;
        }
      } else delete run.loginRequired;
      if (!bound || run.status !== "unknown" || run.canReconcile !== true || rule.trigger !== "manual"
        || run.stepIndex !== rule.steps.length - 1 || rule.steps[run.stepIndex].kind !== "feishuTable"
        || rule.steps[run.stepIndex].confirm !== true) delete run.canReconcile;
      if (run.status !== "pending" || run.waitingForFocus || typeof run.detail !== "string" || !run.detail.trim()
        || !validOffer(run.flowOffer, run.stepIndex)
        || !rule || rule.backgroundOnly || rule.taskId !== run.taskId
        || !run.flowOffer.steps.every((_, i) => isDesktop(rule.steps[run.stepIndex + i]?.kind)))
        run.flowOffer = null;
    }
    return result;
  },
  pending: () => invoke<number>("automation_pending"),
  save: (rule: Rule, expected: Rule | null, expectedRevision: string | null, expectedTask: Task | null, executionId?: string) =>
    invoke<void>("automation_save", { rule, expected, expectedRevision, expectedTask, ...(executionId && { executionId }) }),
  runYunxiao: (rule: Rule) => invoke<void>("automation_start", {
    ruleId: rule.id, expected: rule, executionId: operationId(),
  }),
  remove: (expected: Rule) => invoke<void>("automation_delete", { expected }),
  login: (run: Run) => invoke<void>("automation_login", { id: run.id, expectedDetail: run.detail }),
  resume: (run: Run) => invoke<void>("automation_resume", {
    id: run.id, expectedDetail: run.detail, reconcile: run.canReconcile === true,
  }),
  async recheck(run: Run) {
    const result = await invoke<unknown>("automation_recheck", { id: run.id, expectedDetail: run.detail });
    if (typeof result !== "boolean") throw "窗口核对结果不完整。";
    return result;
  },
  async decide(run: Run, action: ApprovalAction, input?: InputMode) {
    if (action === "flow" && (!run.flowOffer || input === "foreground")) throw "请重新核对确认范围。";
    const approve = action !== "skip";
    return invoke<void>("automation_decide", {
      id: run.id, approve, expectedDetail: run.detail,
      ...(approve && input ? { [input]: true } : {}),
      ...(action === "flow" ? { flowToken: run.flowOffer?.token } : {}),
    });
  },
  start: (rule: Rule) => invoke<void>("automation_start", { ruleId: rule.id, expected: rule }),
  profile: () => invoke<Profile>("integration_profile"),
  saveProfile: (input: Credentials) => invoke<void>("integration_save", { ...input }),
  search: (projectId: string, keyword: string) => invoke<Workitem[]>("integration_search", { projectId, keyword }),
  desktopPermission: () => invoke<DesktopPermission>("desktop_permission"),
  requestDesktopPermission: () => invoke<void>("request_desktop_permission"),
  desktopInfo: () => invoke<DesktopInfo>("desktop_info"),
  desktopTargets: (app: string, kind: DesktopKind) => invoke<string[]>("desktop_targets", { app, kind }),
  desktopPreflight,
  parse: (prompt: string, backgroundOnly = true) => invoke<Proposal>("automation_parse", { prompt, backgroundOnly }),
  imageSupport: (config: AiConfig) => invoke<unknown>("automation_image_support", { config }),
  propose: (prompt: string, config: AiConfig, template = false, image?: string, backgroundOnly = true) =>
    invoke<Proposal>("automation_propose", {
      prompt, config, requestId: operationId(), approved: true, backgroundOnly, ...(template ? { template } : {}), ...(image ? { image } : {}),
    }),
};

type ConnectionPlan = Pick<Rule, "steps" | "workitemId">;

export function needsConnection(rule: ConnectionPlan) {
  return !!rule.workitemId || rule.steps.some(s =>
    ["createWorkitem", "pipeline", "wecom", "webhook"].includes(s.kind));
}

export function missingConnections(rule: ConnectionPlan, profile: Profile): string[] {
  const kinds = rule.steps.map(step => step.kind);
  const required: string[] = [];
  if ((rule.workitemId || kinds.includes("createWorkitem") || kinds.includes("pipeline")) &&
      (!profile.organizationId || !profile.hasToken)) required.push("云效");
  if (kinds.includes("wecom") && !profile.hasWecom) required.push("企微群机器人");
  if (kinds.includes("webhook") && !profile.hasWebhook) required.push("Webhook");
  return required;
}

export function isDesktopState(kind: ActionKind) {
  return ["appCheckOn", "appCheckOff", "appExpand", "appCollapse"].includes(kind);
}

export function needsDesktopPermission(step: Step) {
  const spec = desktopStep(step.kind);
  return !!spec && spec.permission !== false;
}

export function acceptsPrevious(kind: ActionKind, previous?: ActionKind, app?: string) {
  if (!previous || isFeishuEdit(kind) || kind === "feishuTable" || kind === "yunxiaoEdit") return false;
  if (previous === "browser") return kind === "session" ? app === "provider" : ["browser", "ai", "draft"].includes(kind);
  if (previous === "appRead") return kind === "appFill" || kind === "appRequire" || kind === "session";
  return !isDesktop(kind) || !!desktopStep(kind)?.parameter?.variables;
}

function validChoice(value: unknown): value is DesktopChoice {
  return !!value && typeof value === "object"
    && "name" in value && typeof value.name === "string" && !!value.name.trim()
    && "identifier" in value && typeof value.identifier === "string" && !!value.identifier.trim();
}

function validTargets(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 4 && new Set(value).size === value.length
    && value.every((name: unknown) => typeof name === "string" && !!name && name === name.trim()
      && Array.from(name).length <= 160 && !/[\p{Cc}\u2028\u2029]/u.test(name));
}

function validCheck(value: unknown): value is DesktopCheck {
  return !!value && typeof value === "object"
    && "ready" in value && typeof value.ready === "boolean"
    && "app" in value && typeof value.app === "string"
    && "detail" in value && typeof value.detail === "string"
    && "choices" in value && Array.isArray(value.choices) && value.choices.every(validChoice)
    && (!value.ready || value.choices.length === 0)
    && (!("targets" in value) || (validTargets(value.targets)
      && (!value.targets.length || (!value.ready && !value.choices.length))))
    && (!("deferred" in value) || value.deferred === false
      || (value.deferred === true && !value.ready && value.choices.length === 0));
}

// The read-only command needs neither payload text nor connection data.
// Restore the original position so a mixed plan reports the right step.
async function desktopPreflight(plan: readonly (Step | undefined)[]): Promise<(DesktopCheck | undefined)[]> {
  const indexes: number[] = [];
  const steps = plan.flatMap((step, index) => {
    if (!step || !isDesktop(step.kind)) return [];
    const { kind, app, target } = step;
    indexes.push(index);
    return [{ kind, app, target }];
  });
  if (!steps.length) return [];
  const response = await invoke<unknown>("desktop_preflight", { steps });
  const results: unknown[] = Array.isArray(response) ? [...response] : [];
  if (results.length !== steps.length || !results.every(validCheck))
    throw "预检结果不完整，请重新预检。";
  const checks: (DesktopCheck | undefined)[] = [];
  results.forEach((result, i) => {
    // Only an explicit wait can depend on a control before any other desktop
    // step. A missing first target can never be approved as a deferred write.
    checks[indexes[i]] = i === 0 && result.deferred && steps[i].kind !== "appWait"
      ? { ...result, deferred: false } : result;
  });
  return checks;
}

export function mustConfirm(kind: ActionKind) {
  return kind === "browser" || kind === "openUrl" || isDesktop(kind) || isFeishuEdit(kind) || kind === "createWorkitem" || kind === "pipeline" || kind === "fill"
    || kind === "ai" || kind === "session" || kind === "feishuTable" || kind === "feishuDocument" || kind === "yunxiaoEdit";
}

export const yunxiaoEditFields = [
  { value: "status", label: "状态" },
  { value: "plannedStart", label: "计划开始日期" },
  { value: "plannedFinish", label: "计划完成日期" },
  { value: "effort", label: "登记工时（分钟）" },
  { value: "description", label: "追加描述" },
  { value: "comment", label: "发布评论" },
] as const;

export function yunxiaoEditFieldLabel(field: string) {
  return yunxiaoEditFields.find(item => item.value === field)?.label ?? "云效字段";
}

export function mayFillGoal(step: Step) {
  return step.kind === "yunxiaoEdit" && step.field === "description" && step.url.split("/").at(-2) === "req"
    && /^目标：[^\r\n]+$/.test(step.text);
}

// Keep the picker aligned with automation_plan::validate_background_steps.
// Rust checks the same constraints for proposals, saves and claimed work.
const backgroundKinds: ReadonlySet<ActionKind> = new Set<ActionKind>([
  "ai", "session", "draft", "fill", "browser", "appCheck", "appWait", "appRead", "appRequire", "appFill",
  "feishuTable", "feishuDocument", "feishuSetCell", "feishuAppendCell", "feishuAddRow", "yunxiaoEdit",
]);

export function supportsBackground(kind: ActionKind) {
  return backgroundKinds.has(kind);
}

// A draft or model reply can repeat untrusted page instructions. Only a
// step that doesn't use the preceding result breaks the chain.
export function browserResultInputs(steps: readonly Step[]) {
  let previousFromBrowser = false;
  return steps.map(step => {
    const usesPage = previousFromBrowser && (step.text.includes("{{上一步.结果}}")
      || step.kind === "feishuTable" && !step.text);
    previousFromBrowser = step.kind === "browser" || usesPage;
    return usesPage;
  });
}

export function browserInputIssue(step: Step, usesPage: boolean) {
  return usesPage && !acceptsPrevious(step.kind, "browser", step.app)
    ? "网页结果及其衍生内容仅可用于当前 AI 服务商、草稿或后台网页操作。" : "";
}

export function backgroundIssue(steps: Step[]) {
  const index = steps.findIndex(step => !supportsBackground(step.kind) || step.confirm !== true);
  if (index >= 0) return "第 " + (index + 1) + " 步不符合仅后台要求，请改为支持后台且逐步确认的操作。";
  const inputs = browserResultInputs(steps);
  for (const [i, step] of steps.entries()) {
    const problem = browserInputIssue(step, inputs[i]);
    if (problem) return "第 " + (i + 1) + " 步 · " + problem;
  }
  return "";
}

export function canQueueBackground(rule: Rule) {
  return rule.backgroundOnly === true && rule.enabled && !!rule.taskId
    && rule.trigger === "manual" && rule.offsetMinutes === 0 && !!rule.steps.length && !backgroundIssue(rule.steps);
}

export function canRunYunxiaoTogether(rule: Rule): boolean {
  return !rule.backgroundOnly && rule.enabled && !!rule.taskId && rule.trigger === "manual" && rule.offsetMinutes === 0
    && !rule.workitemId && !rule.requireStatus && rule.steps.length > 0 && rule.steps.length <= 8
    && rule.steps.every(step => step.kind === "yunxiaoEdit" && step.url === rule.steps[0].url && !yunxiaoEditIssue(step))
    && new Set(rule.steps.map(step => step.field)).size === rule.steps.length;
}

export function yunxiaoEditIssue(step: Step, portable = false): string {
  if (step.kind !== "yunxiaoEdit") return "";
  if (step.confirm !== true) return "云效编辑必须逐步确认";
  if (!portable && (typeof step.url !== "string" || !isYunxiaoEditUrl(step.url)))
    return "请粘贴完整的云效需求、任务或缺陷链接，不含参数或锚点";
  if (!yunxiaoEditFields.some(item => item.value === step.field)) return "请选择云效字段";
  if ((step.via !== undefined && step.via !== "chrome") || step.source !== undefined || step.sourceIds !== undefined || step.material
    || step.app || step.projectId || step.typeId || step.assignee || step.pipelineId || step.repo || step.tag)
    return "云效编辑包含无关参数";
  if (step.field === "effort") {
    if (!(portable && step.target === "") && (typeof step.target !== "string" || !validCalendarDate(step.target)))
      return "请填写有效的工时登记日（YYYY-MM-DD）";
  } else if (step.target !== "") return "只有登记工时可以填写登记日";
  const value = step.text;
  if (portable && value === "") return "";
  if (typeof value !== "string" || !value.trim() || Array.from(value).length > 2000
    || /\{\{|[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(value.replace(/[\n\t]/g, "")))
    return "请填写 1 至 2000 字的纯文本，不支持变量或控制字符";
  if (step.field === "status" && (value !== value.trim() || /[\n\t]/.test(value) || Array.from(value).length > 128))
    return "请填写单行状态标签，最多 128 字";
  if ((step.field === "description" || step.field === "comment") && value.trim() !== value)
    return "请移除描述或评论首尾的空白";
  if ((step.field === "plannedStart" || step.field === "plannedFinish") && !validCalendarDate(value))
    return "请填写有效的计划日期（YYYY-MM-DD）";
  if (step.field === "effort" && (!/^[1-9][0-9]*$/.test(value) || Number(value) > 4294967295))
    return "登记工时需为正整数分钟";
  return "";
}

export type TableChannel = "chrome" | "cli";

export function defaultTableChannel(): TableChannel {
  return typeof window !== "undefined" && window.navigator?.platform?.startsWith("Mac") ? "chrome" : "cli";
}

export function makeStep(kind: ActionKind, channel?: TableChannel): Step {
  const useTitle = kind !== "session" && kind !== "feishuDocument" && (textLabels[kind] || kind === "appFill");
  const useChrome = kind === "yunxiaoEdit" || ((isFeishuEdit(kind) || kind === "feishuDocument" || kind === "feishuTable")
    && (channel ?? defaultTableChannel()) === "chrome");
  return {
    kind, confirm: kind !== "draft", text: useTitle ? "{{待办.标题}}" : "",
    ...(useChrome ? { via: "chrome" } : {}),
    app: kind === "session" ? "codex" : "", target: "", url: "", field: kind === "yunxiaoEdit" ? "status" : kind === "browser" ? "read" : "",
    projectId: "", typeId: "", assignee: "", pipelineId: "", repo: "", tag: "",
  };
}

export function makeRule(task: Task | null, template?: Rule): Rule {
  const id = operationId();
  const taskId = task?.id ?? "";
  // A copy is a new rule. It cannot inherit permission to use the foreground.
  if (template) {
    const copy = structuredClone(template);
    for (const step of copy.steps) step.confirm = true;
    return { ...copy, id, taskId, enabled: !!taskId, backgroundOnly: true };
  }
  const trigger = task && !task.dueTime ? task.schedule?.waitingUntil ? "followUp" : "manual" : "due";
  return {
    id, taskId, name: "自定义操作", enabled: !!taskId, trigger, offsetMinutes: 0,
    workitemId: "", requireStatus: "", backgroundOnly: true, steps: [makeStep("ai")],
  };
}

export function triggerLabel(rule: Pick<Rule, "trigger" | "offsetMinutes">, task?: Task): string {
  const { trigger, offsetMinutes } = rule;
  const label = triggers[trigger];
  if (trigger === "complete" || trigger === "manual") return label;
  const relative = offsetMinutes
    ? label.slice(0, -1) + (offsetMinutes < 0 ? "前 " : "后 ") + Math.abs(offsetMinutes) + " 分钟"
    : label;
  if (!task) return relative;
  const anchor = trigger === "followUp" ? task.schedule?.waitingUntil
    : task.dueDate && task.dueTime ? task.dueDate + " " + task.dueTime : null;
  if (!anchor || !Number.isInteger(offsetMinutes)) return relative;
  const [day, time] = anchor.split(" ");
  const date = new Date((wallMinutes(day, time) + offsetMinutes) * 60_000);
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() > 0 && date.getUTCFullYear() < 10000
    ? relative + " · " + date.toISOString().slice(0, 16).replace("T", " ") : relative;
}
