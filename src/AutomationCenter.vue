<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import YunxiaoLoginPrompt from "./YunxiaoLoginPrompt.vue";
import { desktopStep } from "./desktopSteps";
import { commandDraft } from "./commandDraft";
import { makeStep, actions, automation, backgroundIssue, canQueueBackground, canRunYunxiaoTogether, mayFillGoal, isDesktop, isFeishuEdit, makeRule, needsConnection, triggerLabel,
  yunxiaoEditFieldLabel, yunxiaoEditIssue, type ApprovalAction, type InputMode,
  type AutomationState, type Rule, type Run, type Profile, type Credentials } from "./automation";
import { needsProvider, provideAutomationAi } from "./useAutomationAi";
import { useApprovalChecks } from "./useApprovalChecks";
import { useActivationGuard } from "./useActivationGuard";
import { builtinDraft, defaultTableChannel, feishuEditIssue, feishuEditRuleIssue, sectionCopies, type SectionCopy } from "./sessionSteps";
import { shortcutApi } from "./shortcut";
import { unlinkBug } from "./yunxiao";
import AutomationLinks from "./AutomationLinks.vue";
import AutomationHistory from "./AutomationHistory.vue";
import { deleteHistory, type HistoryPreview, type HistoryScope } from "./automationHistory";
import AutomationFixedCells from "./AutomationFixedCells.vue";
import { pluginIssue, pluginLabels, readPlugins, setPlugins, type Plugins } from "./automationPlugins";
import { operationId, type Task } from "./tasks";
import AutomationEditor, { type DraftFields } from "./AutomationEditor.vue";
import AutomationConnections from "./AutomationConnections.vue";
import BrowserTaskProgress from "./BrowserTaskProgress.vue";
import { browserStepIssue } from "./browserTask";
import BrowserExtension from "./BrowserExtension.vue";
import YunxiaoConnection from "./YunxiaoConnection.vue";
import { canChooseBrowser } from "./yunxiaoBrowser";
import AutomationPermission from "./AutomationPermission.vue";
import UiIcon from "./UiIcon.vue";

const BrowserFollowup = defineAsyncComponent(() => import("./BrowserFollowup.vue"));
const AutomationGrid = defineAsyncComponent(() => import("./AutomationGrid.vue"));
const AutomationPlugins = defineAsyncComponent(() => import("./AutomationPlugins.vue"));
const AutomationTransfer = defineAsyncComponent(() => import("./AutomationTransfer.vue"));
const props = defineProps<{ taskId: string; tasks: Task[]; initialConnections?: boolean; initialPrompt?: string; initialCommand?: string }>();
const emit = defineEmits<{ createTodo: [title: string]; close: []; resumedLogin: [id: number]; historyDeleted: [] }>();
const loginPrompt = ref<InstanceType<typeof YunxiaoLoginPrompt>>();
const historyPanel = ref<InstanceType<typeof AutomationHistory>>();
const managingHistory = computed(() => !!historyPanel.value?.active);
const dialog = ref<HTMLDialogElement>();
const { hint: aiHint, refreshAi, ready: aiReady } = provideAutomationAi();
const unavailable = ref(false);
const state = shallowRef<AutomationState>();
const profile = shallowRef<Profile>();
// A browser-only workflow needs neither a token nor a Keychain prompt.
const showCredentials = ref(!canChooseBrowser || props.initialConnections);
const plugins = shallowRef<Plugins>();
const readingPlugins = ref(false);
const tabs = { runs: "执行记录", rules: "操作", templates: "模板", connections: "连接", plugins: "插件" };
type Tab = keyof typeof tabs;
const tab = ref<Tab>(props.initialConnections ? "connections" : props.taskId || props.initialCommand || props.initialPrompt !== undefined ? "rules" : "runs");
type Edit = { executionId?: string; initial: Rule; expected: Rule | null; compose: boolean; draft?: DraftFields; canBind: boolean };
const editor = shallowRef<Edit>();
const form = ref<InstanceType<typeof AutomationEditor>>();
const parked = shallowRef<{ tab: Tab; edit: Edit }>();
const transfer = shallowRef<{ source?: Rule }>();
const dirty = ref(false);
const unsaved = computed(() => dirty.value || !!parked.value);
const leavingDraft = computed(() => !!parked.value && !editor.value && !transfer.value && !dirty.value);
const discarding = ref(false);
const discardNote = computed(() => {
  if (leavingDraft.value) return "关闭会丢弃暂存草稿。";
  if (parked.value) return "只放弃当前修改，暂存草稿会保留。";
  return "离开会丢弃未保存的修改。";
});
const title = computed(() => {
  if (managingHistory.value) return "管理执行记录";
  if (discarding.value) return leavingDraft.value ? "放弃暂存草稿？" : "放弃修改？";
  if (transfer.value) return transfer.value.source ? "复制模板" : "导入模板";
  if (editor.value && !editor.value.initial.taskId && !editor.value.canBind) return "操作模板";
  return editor.value || (props.taskId && !parked.value) ? "自定义操作" : "执行中心";
});
const keepEditing = ref<HTMLButtonElement>();
const back = ref<HTMLButtonElement>();
const { locked: discardLocked, guard: guardDiscard } = useActivationGuard();
let previousFocus: HTMLElement | null = null;
let escapeHeld = false;
const deleting = shallowRef<Rule>();
const busy = ref(false);
const checkingRuleId = ref("");
const deferredStart = shallowRef<{ rule: Rule; indexes: number[] }>();
const issue = ref("");
const notice = ref("");
const readFailed = ref(false);
const task = (id: string) => props.tasks.find(t => t.id === id);
const rules = computed(() => state.value?.rules.filter(rule => tab.value === "templates"
  ? !rule.taskId : rule.taskId && (!props.taskId || rule.taskId === props.taskId)) ?? []);
const { locked, guard } = useActivationGuard();
const blocked = computed(() => busy.value || readFailed.value || locked.value);
const openingQuick = ref(false);
const quickError = ref("");
const parkBlocked = computed(() => busy.value || locked.value || form.value?.generating);
const quickBlocked = computed(() => managingHistory.value || parkBlocked.value || openingQuick.value || !!deleting.value || discarding.value);
const restoreBlocked = computed(() => managingHistory.value || blocked.value || dirty.value || !!deleting.value || discarding.value);
const tableCopies = computed(() => {
  const copies = new Map<number, { groups: SectionCopy[]; layout: string }>();
  if (!state.value || tab.value !== "runs") return copies;
  const byId = new Map(state.value.rules.map(rule => [rule.id, rule]));
  for (const run of state.value.runs) {
    if (run.status !== "succeeded" || !run.output) continue;
    const rule = byId.get(run.ruleId);
    if (!rule || rule.taskId !== run.taskId || rule.steps[run.stepIndex]?.kind !== "session") continue;
    const table = rule.steps[run.stepIndex + 1];
    if (table?.kind === "feishuTable") {
      const sameLayout = run.detail.endsWith("\n表格列与分区\n" + table.field);
      copies.set(run.id, { layout: table.field, groups: sameLayout ? sectionCopies(run.output, table.field) : [] });
    }
  }
  return copies;
});
const permissionFailure = computed(() => state.value?.runs.find(run => run.permissionDenied));
const foregroundChoice = shallowRef<Run>();
const windowFocused = ref(document.hasFocus());
const loadingApprovals = ref(false);
// A returning click can precede the list reply or a fresh desktop check.
// Only cards already verified before blur can accept a click during a recheck.
const rechecking = shallowRef(new Set<number>());
const waiting = shallowRef<{ run: Run; rule?: Rule; action: ApprovalAction; input?: InputMode }>();
const checks = useApprovalChecks(state, (run, allowForeground) => {
  const lostInput = foregroundChoice.value?.id === run.id && !allowForeground;
  if (lostInput) foregroundChoice.value = undefined;
  if (!rechecking.value.has(run.id) || lostInput || checks.current(run)?.error) guard();
  if (waiting.value?.run.id === run.id && !loadingApprovals.value) finishApproval();
});
function runRule(run: Run) {
  return state.value?.rules.find(r => r.id === run.ruleId && r.taskId === run.taskId);
}
function canContinue(run: Run) {
  if (!(run.status === "failed" && run.canResume === true) && !(run.status === "unknown" && run.canReconcile === true)) return false;
  const rule = runRule(run);
  const owner = task(run.taskId);
  return !!rule?.enabled && !!owner && (!owner.completed || rule.trigger === "complete") && !disabledRule(run);
}
function stepProgress(run: Run) {
  // Old receipts may predate a change to the rule. Only a current run or
  // a checked checkpoint can safely use today's step count.
  const current = ["queued", "pending", "approved", "running", "watching"].includes(run.status)
    || run.canResume || run.canReconcile;
  const total = current ? runRule(run)?.steps.length : undefined;
  const position = "第 " + (run.stepIndex + 1) + " 步";
  return total && total > 1 && total > run.stepIndex ? position + " / 共 " + total + " 步" : position;
}
function continueRun(run: Run, event: MouseEvent) {
  if (event.detail > 1 || blocked.value || waiting.value || loadingApprovals.value || tab.value !== "runs"
    || !state.value?.runs.includes(run) || !canContinue(run)) return;
  const message = run.canReconcile
    ? "已请求核对原表，复用上次数据。请确认差异后再写入。"
    : `已请求从第 ${run.stepIndex + 1} 步继续。重新预检后需再次确认。`;
  void write(() => automation.resume(run), message);
}
function resumedLogin(id: number) {
  emit("resumedLogin", id);
  notice.value = "已请求继续云效操作。重新核对后仍需确认写入。";
  guard();
  refresh();
}
function disabledRule(run: Run) {
  const rule = runRule(run);
  if (!rule) return "";
  const step = rule.steps[run.stepIndex];
  if (rule.backgroundOnly) {
    if (run.requiresForeground) return "此步骤需要前台操作，仅后台模式已阻止。";
    const problem = backgroundIssue(rule.steps);
    if (problem) return problem;
  }
  if (step?.kind === "browser") {
    if (!rule.backgroundOnly || run.waitingForFocus || typeof run.detail !== "string" || !run.detail.trim())
      return "请重新核对后台网页操作和预览。";
    const problem = browserStepIssue(step, rule.steps[run.stepIndex - 1]?.kind);
    if (problem) return problem;
  }
  if (step && isFeishuEdit(step.kind)) {
    if (run.waitingForFocus || typeof run.detail !== "string" || !run.detail.trim())
      return "请重新核对飞书表格操作和预览。";
    const problem = feishuEditRuleIssue(rule) || feishuEditIssue(step);
    if (problem) return problem;
  }
  if (step?.kind === "yunxiaoEdit") {
    if (rule.trigger !== "manual" || rule.offsetMinutes !== 0 || run.waitingForFocus
      || typeof run.detail !== "string" || !run.detail.trim()) return "请重新核对云效操作和预览。";
    const problem = yunxiaoEditIssue(step);
    if (problem) return problem;
  }
  return pluginIssue(plugins.value, rule.steps);
}
function approvalBlocked(run: Run) {
  const check = checks.current(run);
  return blocked.value || !!waiting.value || !!disabledRule(run) || !!check?.error
    || (check?.pending === true && !rechecking.value.has(run.id));
}
let generation = 0;
let timer: number | undefined;

function close() {
  emit("close");
}
function nativeClose() {
  if (!dialog.value || dialog.value.open) return;
  if (!unsaved.value && !busy.value) return close();
  // Keep the editor and pending IPC alive. Only an explicit user action can reopen it.
  unavailable.value = true;
}
function continueEditing() {
  // A second click can land on a decision button when the list reappears.
  if (!editor.value && !transfer.value) guard();
  discarding.value = false;
  const control = previousFocus;
  previousFocus = null;
  nextTick(() => {
    const target = control?.isConnected && dialog.value?.contains(control) ? control : back.value;
    target?.focus({ preventScroll: true });
  });
}
function discard() {
  guard();
  previousFocus = null;
  discarding.value = false;
  if (!editor.value && !transfer.value) {
    if (!dirty.value || !parked.value) return close();
    // Discard only unsaved connection fields. Closing the parked editor is a separate choice.
    dirty.value = false;
    return select("connections");
  }
  dirty.value = false;
  transfer.value = undefined;
  editor.value = undefined;
  issue.value = notice.value = "";
  void refresh();
}
function cancel() {
  if (busy.value || historyPanel.value?.cancel()) return;
  if (editor.value && transfer.value?.source) {
    transfer.value = undefined;
    issue.value = notice.value = "";
    guard();
    return;
  }
  if (discarding.value) return continueEditing();
  if (deleting.value) {
    deleting.value = undefined;
    return;
  }
  if (!dirty.value && !leavingDraft.value) return discard();
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  discarding.value = true;
  guardDiscard();
  nextTick(() => keepEditing.value?.focus());
}
function sameApproval(a: Run, b: Run) {
  return a.id === b.id && a.ruleId === b.ruleId && a.taskId === b.taskId && a.stepIndex === b.stepIndex
    && a.detail === b.detail && a.requiresForeground === b.requiresForeground && a.waitingForFocus === b.waitingForFocus && a.foregroundAvailable === b.foregroundAvailable
    && a.backgroundOnlyAvailable === b.backgroundOnlyAvailable && a.flowOffer?.token === b.flowOffer?.token
    && a.flowOffer?.steps.length === b.flowOffer?.steps.length
    && (!a.flowOffer || a.flowOffer.steps.every((line, i) => line === b.flowOffer?.steps[i]));
}
function approvalsChanged(previous: Run[], current: Run[]) {
  const actionable = (run: Run) => run.status === "pending" || run.canResume || run.canReconcile;
  const before = previous.filter(actionable);
  const after = current.filter(actionable);
  return after.length !== before.length || after.some((run, i) => run.status !== before[i].status || !sameApproval(run, before[i]));
}
async function load(review = false) {
  waiting.value = undefined;
  if (review) void refreshAi();
  loadingApprovals.value = review && tab.value === "runs";
  if (tab.value !== "runs") checks.clear();
  deferredStart.value = undefined;
  const current = ++generation;
  readingPlugins.value = tab.value === "plugins";
  try {
    if (tab.value === "plugins") {
      const status = await readPlugins();
      if (current === generation) plugins.value = status;
    } else if (tab.value === "connections") {
      if (showCredentials.value) {
        const result = await automation.profile();
        if (current === generation) profile.value = result;
      }
    } else {
      const [result, status] = await Promise.all([automation.list(), readPlugins()]);
      if (current === generation) {
        // A new approval can appear under the click that brought us back.
        const changed = tab.value === "runs" && (!state.value || approvalsChanged(state.value.runs, result.runs));
        if (changed) guard();
        const choice = foregroundChoice.value;
        if (choice && (!result.runs.some(run => selectedInput(run) === "foreground")
          || (loadingApprovals.value && choice.flowOffer))) {
          foregroundChoice.value = undefined;
          guard();
        }
        state.value = result;
        plugins.value = status;
        if (!status?.desktop) checks.clear();
        else if (loadingApprovals.value && dialog.value?.open) {
          const eligible = result.runs.filter(run => !disabledRule(run));
          rechecking.value = new Set(changed ? [] : eligible.filter(run => {
            const check = checks.current(run);
            return check && !check.pending && !check.error;
          }).map(run => run.id));
          checks.review(eligible);
        } else checks.retain(result.runs);
      }
    }
    if (current === generation) readFailed.value = false;
  } catch {
    if (current === generation) readFailed.value = true;
  } finally {
    if (current === generation) {
      loadingApprovals.value = false;
      readingPlugins.value = false;
      finishApproval();
    }
  }
}
function refresh(review = true) {
  if (managingHistory.value) return;
  if (!review && (loadingApprovals.value || waiting.value)) return;
  if (!busy.value && !editor.value && !transfer.value && !deleting.value && !dirty.value) void load(review);
}
function onWindowBlur() {
  escapeHeld = false;
  waiting.value = undefined;
  windowFocused.value = false;
}
function onWindowFocus() {
  const returning = !windowFocused.value;
  windowFocused.value = true;
  if (!dialog.value?.open || !state.value || tab.value !== "runs" || editor.value) return;
  refresh(returning);
}
function select(value: Tab) {
  if (busy.value || dirty.value || deleting.value || managingHistory.value) return;
  if (tab.value !== value) {
    foregroundChoice.value = undefined;
    showCredentials.value = !canChooseBrowser;
  }
  tab.value = value;
  profile.value = undefined;
  issue.value = notice.value = "";
  void refresh();
}
function edit(expected: Rule | null, initial: Rule, compose = false, draft?: DraftFields, canBind = false) {
  beginEdit({ initial, expected, compose, draft, canBind });
}
function beginEdit(source: Edit) {
  generation++;
  deferredStart.value = undefined;
  issue.value = notice.value = "";
  editor.value = source;
}
async function openQuickEntry(event: MouseEvent) {
  if (quickBlocked.value || event.detail > 1) return;
  openingQuick.value = true;
  quickError.value = "";
  try {
    await shortcutApi.show();
  } catch (reason) {
    quickError.value = typeof reason === "string" ? reason : "无法打开快速录入，请稍后重试。";
  } finally {
    openingQuick.value = false;
    guard();
  }
}
function parkDraft() {
  if (!editor.value || !form.value || parked.value || parkBlocked.value) return;
  // Keep the original expected rule for the save conflict check, even if the list refreshes.
  parked.value = { tab: tab.value, edit: { ...editor.value, ...form.value.snapshot() } };
  editor.value = undefined;
  dirty.value = discarding.value = false;
  select(tab.value);
  guard();
}
function restoreDraft() {
  if (!parked.value || editor.value || transfer.value || restoreBlocked.value) return;
  const saved = parked.value.edit;
  tab.value = parked.value.tab;
  parked.value = undefined;
  profile.value = undefined;
  foregroundChoice.value = undefined;
  beginEdit(saved);
  dirty.value = true;
  guard();
}
function openTransfer(source?: Rule) {
  if (blocked.value || deleting.value) return;
  issue.value = notice.value = "";
  transfer.value = { source };
  guard();
}
function describeTemplate(text: string) {
  if (blocked.value || !transfer.value || transfer.value.source || !text.trim() || text.length > 2000) return;
  transfer.value = undefined;
  edit(null, makeRule(null), true, { prompt: text, replacing: false, direction: 0, minutes: 30 });
  dirty.value = true;
  guard();
}
function editImported(rule: Rule) {
  if (blocked.value || !transfer.value || transfer.value.source) return;
  transfer.value = undefined;
  edit(null, rule);
  dirty.value = true;
  guard();
}
async function copyTemplate(content: string) {
  if (blocked.value || !transfer.value?.source) return;
  busy.value = true;
  issue.value = "";
  try {
    await navigator.clipboard.writeText(content);
    transfer.value = undefined;
    notice.value = "模板已复制。对方可在「模板」中选择「导入模板」。";
  } catch {
    issue.value = "无法写入剪贴板，请在「查看模板原文」中手动复制全文。";
  } finally {
    busy.value = false;
    guard();
  }
}
function requestDelete(rule: Rule, event: MouseEvent) {
  if (blocked.value || deleting.value || event.detail > 1) return;
  deleting.value = rule;
  guard();
}
const builtins = [
  { kind: "document", name: "追加飞书正文", icon: "document", hint: "写到文档末尾或指定标题下，无需 AI" },
  { kind: "table", name: "自定义填表", icon: "rows", hint: "按你的指令和资料整理，不自动选取待办" },
  { kind: "weekly", name: "飞书周报", icon: "calendar", hint: "按周选取待办，整理本周工作和下周计划" },
] as const;
type Builtin = typeof builtins[number]["kind"];
function missingFor(kind: Builtin) {
  if (!plugins.value) return "请刷新插件状态";
  return [!plugins.value.feishu && "飞书表格", kind !== "document" && !plugins.value.session && "新建会话"]
    .filter(Boolean).join("、");
}
async function useBuiltin(kind: Builtin, event: MouseEvent) {
  const expected = plugins.value;
  if (!expected || blocked.value || deleting.value || event.detail > 1) return;
  if (missingFor(kind)) {
    const next = { ...expected, feishu: true, session: expected.session || kind !== "document" };
    await write(() => setPlugins(expected, next), "插件已启用，请选择模板开始编辑");
    return;
  }
  const draft = builtinDraft(kind, "provider", defaultTableChannel());
  create({ ...makeRule(null), ...draft });
  guard();
}
function previewsDocument(rule: Rule) {
  return rule.trigger === "manual" && rule.steps.some(step =>
    step.via === "chrome" && (step.kind === "feishuDocument" || isFeishuEdit(step.kind)));
}
function webDraft(action: "search" | "fill" | "read", content: string) {
  if (blocked.value || unsaved.value || waiting.value) return;
  const initial = makeRule(null);
  initial.trigger = "manual";
  initial.name = "Chrome 后台网页";
  initial.steps = [{ ...makeStep("browser"), field: action, text: content }];
  edit(null, initial, false, undefined, true);
  dirty.value = true;
  guard();
}
function create(template?: Rule, prompt?: string) {
  const subject = props.taskId ? task(props.taskId) : null;
  if (props.taskId && (!subject || subject.completed)) {
    issue.value = "请先选择未完成的待办。";
    return;
  }
  const initial = makeRule(subject ?? null, template);
  if (!subject && !template) initial.trigger = "manual";
  const draft = prompt === undefined ? undefined : { prompt, replacing: false, direction: 0, minutes: 30 };
  edit(null, initial, !template, draft, !subject);
  if (prompt) dirty.value = true;
}
async function write(operation: () => Promise<void>, message = "", target = tab.value) {
  if (blocked.value || !dialog.value?.open) return;
  const enteringRuns = target === "runs" && tab.value !== "runs";
  generation++;
  busy.value = true;
  issue.value = notice.value = "";
  try {
    await operation();
    editor.value = deleting.value = profile.value = undefined;
    dirty.value = false;
    notice.value = message;
    tab.value = target;
  } catch (reason) {
    issue.value = String(reason);
    deleting.value = undefined;
  } finally {
    if (!editor.value && !dirty.value) await load(enteringRuns || loadingApprovals.value);
    guard();
    busy.value = false;
  }
}
watch(managingHistory, active => {
  if (active) {
    // Freeze the displayed list, including any in-flight timer read. The
    // native preview and deletion both recheck eligibility independently.
    generation++;
    notice.value = issue.value = quickError.value = "";
    foregroundChoice.value = undefined;
  } else if (!busy.value && dialog.value?.open) {
    // Returning from management is an explicit return to the approvals view.
    refresh();
  }
});
function removeHistory(scope: HistoryScope, preview: HistoryPreview) {
  if (!managingHistory.value || waiting.value || loadingApprovals.value) return;
  void write(async () => {
    try {
      await deleteHistory(scope, preview);
    } finally {
      // A missing receipt may still mean the transaction committed. Do not
      // redisplay old outputs or login signals if reloading also fails.
      state.value = undefined;
      emit("historyDeleted");
    }
  }, `已删除 ${preview.count} 条执行记录`);
}
function togglePlugin(key: keyof Plugins) {
  const expected = plugins.value;
  if (!expected || tab.value !== "plugins") return;
  const next = { ...expected, [key]: !expected[key] };
  void write(() => setPlugins(expected, next), pluginLabels[key] + (next[key] ? "已启用" : "已停用"));
}
function saveProfile(input: Credentials) {
  void write(() => automation.saveProfile(input), "连接已保存");
}
async function save(rule: Rule, revision: string | null, expectedTask: Task | null, runNow = false) {
  const source = editor.value;
  if (!source) return;
  if (runNow) {
    const background = canQueueBackground(rule);
    if ((!background && !canRunYunxiaoTogether(rule)) || expectedTask?.id !== rule.taskId || task(rule.taskId)?.completed !== false) {
      issue.value = "待办或操作已变化，请返回修改并重新预览。";
      return;
    }
    const message = background ? "已加入后台队列，请在执行记录中逐步确认" : "操作已保存，已请求本次执行";
    // A missing IPC reply can follow a committed save. Keep the same receipt
    // id while this editor is open so another click cannot enqueue it twice.
    const request = source.executionId ??= operationId();
    return write(async () => {
      try {
        await automation.save(rule, source.expected, revision, expectedTask, request);
      } catch (error) {
        throw String(error) + "。请先查看执行记录，核对本次请求是否已入队。";
      }
    }, message, "runs");
  }
  await write(async () => {
    if (rule.enabled && needsConnection(rule) && revision === null) throw Error("请先读取连接信息再保存。");
    await automation.save(rule, source.expected, revision, expectedTask);
  }, rule.taskId ? "操作已保存" : "模板已保存", rule.taskId ? "rules" : "templates");
}
async function preflight(rule: Rule, approved: number[]) {
  const current = ++generation;
  busy.value = true;
  checkingRuleId.value = rule.id;
  issue.value = notice.value = "";
  try {
    const results = await automation.desktopPreflight(rule.steps);
    if (!dialog.value?.open || current !== generation) throw "执行中心已关闭，未启动操作。";
    if (task(rule.taskId)?.completed !== false)
      throw "待办已变化，请重新核对。";
    const failed = results.flatMap((result, index) => result && !result.ready ? [index] : []);
    if (!failed.length) return true;

    // Only the exact steps marked as deferred can be checked later.
    // A new missing step needs fresh consent even on the same rule.
    const blocking = failed.find(index => !results[index]?.deferred);
    const first = blocking ?? failed[0];
    if (blocking === undefined) {
      if (failed.every(index => approved.includes(index))) return true;
      deferredStart.value = { rule, indexes: failed };
      guard();
    }
    issue.value = `第 ${first + 1} 步预检未通过。${results[first]?.detail}`;
  } catch (reason) {
    issue.value = String(reason);
  } finally {
    checkingRuleId.value = "";
    busy.value = false;
  }
  return false;
}
async function start(rule: Rule, event: MouseEvent, allowLater = false) {
  if (blocked.value || event.detail > 1) return;
  const disabled = pluginIssue(plugins.value, rule.steps);
  if (disabled) { issue.value = disabled; return; }
  const approved = allowLater ? deferredStart.value : undefined;
  if (allowLater && approved?.rule !== rule) return;
  deferredStart.value = undefined;
  if (rule.steps.some(step => isDesktop(step.kind))) {
    const article = event.currentTarget instanceof Element ? event.currentTarget.closest("article") : null;
    const ready = await preflight(rule, approved?.indexes ?? []);
    if (!ready) {
      await nextTick();
      article?.scrollIntoView({ block: "end" });
      return;
    }
  }
  void write(() => automation.start(rule), "已请求手动执行，请核对步骤", "runs");
}
function runYunxiao(rule: Rule, event: MouseEvent) {
  if (blocked.value || deleting.value || event.detail > 1 || !rules.value.includes(rule)
    || task(rule.taskId)?.completed !== false || !canRunYunxiaoTogether(rule)) return;
  void write(() => automation.runYunxiao(rule), "已授权本次执行，请查看执行记录", "runs");
}
function canUseInput(run: Run, mode: InputMode) {
  if (run.status !== "pending" || run.waitingForFocus || typeof run.detail !== "string") return false;
  const kind = runRule(run)?.steps[run.stepIndex]?.kind;
  if (kind && kind !== "appFill") return false;
  return mode === "backgroundOnly" ? run.backgroundOnlyAvailable === true
    : !runRule(run)?.backgroundOnly && run.foregroundAvailable === true && checks.current(run)?.foreground !== false;
}
function selectedInput(run: Run): InputMode | undefined {
  if (foregroundChoice.value && sameApproval(foregroundChoice.value, run) && canUseInput(run, "foreground"))
    return "foreground";
  if (canUseInput(run, "backgroundOnly")) return "backgroundOnly";
}
function toggleForeground(run: Run) {
  if (approvalBlocked(run) || !state.value?.runs.includes(run) || !canUseInput(run, "foreground")) return;
  foregroundChoice.value = selectedInput(run) === "foreground" ? undefined : run;
  guard();
}
function foregroundAction(run: Run) {
  const kind = runRule(run)?.steps[run.stepIndex]?.kind;
  return run.requiresForeground === true || !!(kind && desktopStep(kind)?.foreground);
}
function confirmationLabel(run: Run) {
  if (selectedInput(run) === "foreground") return "确认前台输入";
  const kind = runRule(run)?.steps[run.stepIndex]?.kind;
  if (kind === "openUrl") return "确认打开网页";
  if (foregroundAction(run)) return kind === "feishuTable" ? "授权前台写入" : "确认前台操作";
  switch (kind) {
    case "browser": return "确认后台操作";
    case "yunxiaoEdit": return "确认写入云效";
    case "session": return "确认发送并新建会话";
    case "feishuSetCell":
    case "feishuAppendCell":
    case "feishuAddRow":
    case "feishuDocument":
    case "feishuTable": return "确认写入飞书";
    default: return "确认执行";
  }
}
function approve(run: Run, action: ApprovalAction, event: MouseEvent) {
  if (blocked.value || waiting.value || event.detail > 1 || run.status !== "pending" || !state.value?.runs.includes(run)) return;
  if (action !== "skip" && approvalBlocked(run)) return;
  waiting.value = { run, rule: runRule(run), action, input: selectedInput(run) };
  if (!loadingApprovals.value) finishApproval();
}
function finishApproval() {
  if (!waiting.value) return;
  const { run, rule, action, input } = waiting.value;
  const current = state.value?.runs.find(item => item.id === run.id);
  if (blocked.value || discarding.value || !dialog.value?.open || tab.value !== "runs" || current?.status !== "pending"
    || !sameApproval(run, current) || input !== selectedInput(current)
    || (current !== run && JSON.stringify(rule) !== JSON.stringify(runRule(current)))) {
    waiting.value = undefined;
    return;
  }
  if (action !== "skip" && checks.current(current)?.pending) return;
  waiting.value = undefined;
  if (action !== "skip" && approvalBlocked(current)) return;
  foregroundChoice.value = undefined;
  // The refreshed card owns the decision status, including fast completions.
  void write(() => automation.decide(run, action, input));
}
async function copy(text: string) {
  issue.value = notice.value = "";
  try {
    await navigator.clipboard.writeText(text);
    notice.value = "已复制，请核对后自行使用";
  } catch { issue.value = "无法访问剪贴板，请选中结果手动复制。"; }
}
async function initialize() {
  await load(true);
  if (editor.value || tab.value !== "rules") return;
  if (props.initialCommand) {
    const draft = commandDraft(props.initialCommand);
    if (!draft) {
      issue.value = "无法识别这条指令，请从推荐列表中重新选择。";
      return;
    }
    const fields = draft.prompt === undefined ? undefined : { prompt: draft.prompt, replacing: false, direction: 0, minutes: 30 };
    edit(null, draft.rule, !!fields, fields, true);
    dirty.value = true;
    guard();
  } else if (props.initialPrompt !== undefined && state.value) create(undefined, props.initialPrompt);
  else if (props.taskId && state.value && !rules.value.length) create();
}
function onDialogKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229) {
    // Some WebViews deliver a non-cancelable dialog cancel after consecutive Esc presses.
    event.preventDefault();
    escapeHeld = true;
    if (!event.repeat) cancel();
    return;
  }
  if (event.repeat && (event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement)
    event.preventDefault();
}
function nativeCancel(event: Event) {
  if (!escapeHeld) cancel();
  if (!event.cancelable && unsaved.value) requestAnimationFrame(show);
}
function onKeyup(event: KeyboardEvent) {
  if (event.key === "Escape") escapeHeld = false;
}
function show() {
  const el = dialog.value;
  if (!el || el.open) return;
  foregroundChoice.value = undefined;
  try { el.showModal(); }
  catch { unavailable.value = true; return; }
  unavailable.value = !el.open;
  if (!el.open) return;
  if (timer !== undefined) {
    if (checkingRuleId.value) generation++;
    if (tab.value === "runs") refresh();
    guard();
    return;
  }
  void initialize();
  timer = window.setInterval(() => {
    if (el.open && state.value && !document.hidden && tab.value === "runs") refresh(false);
  }, 5000);
}
function resume(taskId: string) {
  if (props.taskId !== taskId && !unsaved.value && !busy.value) return false;
  show();
  return true;
}
function showConnections() {
  if (!dialog.value?.open) return false;
  if (tab.value === "connections" && showCredentials.value) return true;
  if (editor.value || transfer.value || dirty.value || discarding.value || deleting.value || busy.value || managingHistory.value) {
    if (!issue.value) issue.value = editor.value && !parked.value
      ? "当前操作已保留，可先暂存草稿，再打开「连接」。" : "当前操作已保留，请完成后打开「连接」。";
    return false;
  }
  select("connections");
  if (!showCredentials.value) openCredentials();
  return true;
}
function openCredentials() {
  showCredentials.value = true;
  refresh();
}
defineExpose({ resume, showConnections });
onMounted(() => {
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("keyup", onKeyup, true);
  show();
});
onBeforeUnmount(() => {
  generation++;
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("focus", onWindowFocus);
  window.removeEventListener("keyup", onKeyup, true);
  window.clearInterval(timer);
  dialog.value?.close();
});
</script>

<template>
  <div v-if="unavailable" class="banner error" role="alert">
    <span>{{ unsaved ? "执行中心意外关闭，未保存的修改仍在。" : "执行中心暂时无法打开。" }}</span>
    <button type="button" @click="show">重新打开执行中心</button>
    <button v-if="!unsaved && !busy" type="button" @click="close">关闭</button>
  </div>
  <dialog ref="dialog" class="actions-center" :class="{ confirming: discarding }" aria-labelledby="automation-title"
    :aria-describedby="discarding ? 'automation-discard-note' : undefined" @cancel.prevent="nativeCancel" @close="nativeClose"
    @keydown.stop="onDialogKeydown">
    <header>
      <UiIcon :name="discarding ? 'alert' : 'route'" :size="19"/>
      <h2 id="automation-title">{{ title }}</h2>
      <button v-if="managingHistory" type="button" :disabled="busy" aria-label="返回执行记录" @click="cancel">
        <UiIcon name="chevron-left"/>
      </button>
      <template v-else-if="!discarding">
        <button type="button" class="draft" :disabled="quickBlocked"
          title="打开独立的快速录入窗口，保留当前编辑" @click="openQuickEntry">快速录入</button>
        <button v-if="editor && !parked && !transfer" type="button" class="draft" :disabled="parkBlocked"
          title="仅在本次执行中心保留，恢复后需重新预览" @click="parkDraft">暂存草稿</button>
        <button v-if="parked && !editor && !transfer" type="button" class="draft" :disabled="restoreBlocked"
          @click="restoreDraft">恢复草稿</button>
        <button v-if="!editor && !transfer" type="button" :disabled="busy || dirty || !!deleting" aria-label="刷新执行中心" @click="refresh()"><UiIcon name="refresh" :size="16"/></button>
        <button ref="back" type="button" autofocus :disabled="busy" :aria-label="editor && transfer ? '返回模板草稿' : editor || transfer ? '返回操作列表' : '关闭执行中心'" @click="cancel">
          <UiIcon :name="editor || transfer ? 'chevron-left' : 'x'"/>
        </button>
      </template>
    </header>
    <div v-if="discarding" class="message">
      <p id="automation-discard-note" role="alert">{{ discardNote }}</p>
      <footer>
        <button ref="keepEditing" type="button" class="primary" @click="continueEditing">继续编辑</button>
        <button class="danger" type="button" :disabled="discardLocked" @click="discard">放弃修改</button>
      </footer>
    </div>
    <template v-else>
      <p v-if="quickError" class="panel-error" role="alert">{{ quickError }}</p>
      <p v-if="readFailed" class="panel-error" role="alert">读取失败，请刷新后再操作。</p>
      <p v-if="issue" class="panel-error" role="alert">{{ issue }}</p>
      <p v-else-if="notice" role="status" class="notice">{{ notice }}</p>
    </template>
    <!-- Keep the draft mounted, including the original fields and scroll position. -->
    <div v-show="!discarding" class="body" :inert="discarding || (!!editor && locked)">
      <AutomationTransfer v-if="transfer" :source="transfer.source" :plugins="plugins" :busy="blocked"
        @describe="describeTemplate" @edit="editImported" @copy="copyTemplate" @dirty="dirty=$event"/>
      <div v-if="editor" v-show="!transfer" class="editor-frame">
        <AutomationEditor ref="form" :plugins="plugins" :initial="editor.initial" :ai-ready="aiReady" :tasks="tasks" :compose="editor.compose" :draft="editor.draft"
          :can-bind="editor.canBind"
          :saving="busy" @dirty="dirty=true" @modify="issue=''" @share="openTransfer" @save="save" />
      </div>
      <template v-else-if="!transfer">
        <nav v-show="!managingHistory" class="segments" aria-label="执行中心分类">
          <button v-for="(name, id) in tabs" type="button" :key="id" :aria-pressed="tab===id"
            :disabled="busy || dirty || !!deleting" @click="select(id)">{{ name }}</button>
        </nav>
        <YunxiaoLoginPrompt v-if="tab==='runs' && state && !discarding && !unavailable && !readFailed"
          v-show="!managingHistory" ref="loginPrompt" :listing="state" :tasks="tasks" :disabled="blocked || !!waiting || loadingApprovals || managingHistory"
          @resumed="resumedLogin" @refresh="refresh()" @changed="guard"/>
        <p v-if="readingPlugins && !plugins" role="status">正在读取插件状态…</p>
        <AutomationPlugins v-else-if="tab==='plugins'" :plugins="plugins"
          :disabled="blocked || readingPlugins" @toggle="togglePlugin"/>
        <template v-else-if="tab==='connections'">
          <AutomationConnections v-if="profile" :profile="profile" :key="profile.revision" :saving="blocked" @dirty="dirty=$event" @save="saveProfile">
            <BrowserExtension :disabled="blocked"/>
            <YunxiaoConnection v-if="canChooseBrowser" :disabled="blocked"/>
          </AutomationConnections>
          <div v-else class="panel-scroll">
            <BrowserExtension :disabled="busy || locked"/>
            <YunxiaoConnection v-if="canChooseBrowser" :disabled="busy || locked"/>
            <button v-if="!showCredentials" type="button" :disabled="busy || locked" @click="openCredentials">配置 API 和 Webhook</button>
            <p v-else-if="!readFailed">正在读取连接…</p>
          </div>
        </template>
        <p v-else-if="!state && !readFailed" role="status">正在读取操作和执行记录…</p>
        <AutomationHistory v-else-if="state && tab==='runs'" ref="historyPanel" :runs="state.runs" :busy="busy"
          :task-title="id => task(id)?.title || '原待办已移除'" :step-progress="stepProgress"
          :disabled="blocked || !!waiting || loadingApprovals" @remove="removeHistory" @guard="guard">
          <template #before>
            <BrowserFollowup :disabled="blocked || unsaved || !!waiting" @draft="webDraft" @todo="emit('createTodo', $event)"/>
            <p v-if="state.linkIssue" role="alert" class="panel-error">云效联动信息不完整，请刷新执行中心。</p>
            <AutomationLinks v-if="state.links?.length" :links="state.links" :disabled="blocked"
              :collapsed="state.runs.some(run => run.status==='pending')" @unlink="link => write(() => unlinkBug(link), '已停止后续联动')"/>
            <div v-if="!state.runs.length && !state.links?.length && !state.linkIssue" class="empty-runs">
              <UiIcon name="clock" :size="26"/>
              <strong>还没有执行记录</strong>
              <p>在待办的「…」中添加自定义操作。需要确认的步骤和执行结果会显示在这里。</p>
              <button class="primary" type="button" :disabled="blocked" @click="create()">添加操作</button>
            </div>
          </template>
          <template #default="{run}">
            <p v-if="run.status==='pending' && runRule(run)?.backgroundOnly">仅后台 · 仅授权当前步骤，不切换窗口。</p>
            <template v-if="runRule(run)?.steps[run.stepIndex]?.kind==='browser'">
              <p v-if="run.status==='pending'" class="warning">请核对 Chrome 账号和网站。确认后，如需授权，请及时点击 Chrome 工具栏的「待办清单」扩展。</p>
              <BrowserTaskProgress v-if="run.status==='running' || run.status==='approved'" :key="run.id" :id="run.id"
                :queued="run.status==='approved'"
                :disabled="blocked || !!waiting" @refresh="refresh(false)"/>
            </template>
            <p v-if="run.reason && (run.status==='failed' || run.status==='unknown')" class="run-reason">
              <strong>{{ run.status==='failed' ? '失败原因' : '需核对的原因' }}</strong> {{ run.reason }}
            </p>
            <p v-if="run.status==='unknown'" class="warning">{{ run.canReconcile && canContinue(run)
              ? "可能已部分写入。请先核对原表。续填沿用上次行数据，不再调用模型。重新核对差异并确认后才会写入。"
              : "操作可能已经生效，请先核对目标中的实际结果。不会自动重试。" }}</p>
            <p v-if="run.status==='succeeded' && !run.output && !run.detail">本步已完成，未返回其他内容。</p>
            <p v-if="run.status==='pending' && runRule(run)?.steps[run.stepIndex]?.kind==='openUrl'" class="warning">仅本次授权打开网页，Chrome 可能切到前台。</p>
            <p v-else-if="run.status==='pending' && foregroundAction(run)" class="warning">确认后将操作前台窗口，可能切换应用或移动指针。仅授权本次。</p>
            <p v-if="run.status==='pending' && runRule(run)?.steps[run.stepIndex]?.kind==='yunxiaoEdit'" class="warning">
              请核对 Chrome 中的工作项和字段值。仅授权这一步，后续写入需再次确认。
            </p>
            <div v-if="run.status==='queued' && run.waitingForFocus===true" class="notice" role="status">
              {{ windowFocused ? "正在核对下一步…" : "请切回待办清单核对下一步" }}
            </div>
            <div v-else-if="checks.current(run)?.error" class="check-error" role="alert">{{ checks.current(run)?.error }}</div>
            <div v-else-if="waiting?.run.id===run.id" class="notice" role="status">正在核对本次确认…</div>
            <div v-else-if="checks.current(run)?.pending && !rechecking.has(run.id)" class="notice" role="status">正在核对当前窗口和控件…</div>
            <template v-if="run.detail && !run.waitingForFocus">
              <details v-if="(run.status==='failed' || run.status==='unknown') && run.reason && run.detail!==run.reason">
                <summary>查看执行详情</summary>
                <div class="output">{{ run.detail }}</div>
              </details>
              <div v-else-if="(run.status!=='failed' && run.status!=='unknown') || !run.reason" class="output">{{ checks.display(run, task(run.taskId)?.title) }}</div>
            </template>
            <p role="alert" v-if="run.status==='pending' && disabledRule(run)">{{ disabledRule(run) }}</p>
            <AutomationPermission v-if="plugins?.desktop && run === permissionFailure" failed-run />
            <div v-if="run.output && run.detail!==run.output" class="output">{{ run.output }}</div>
            <template v-if="tableCopies.has(run.id)">
              <AutomationGrid v-if="tableCopies.get(run.id)?.groups.length"
                v-bind="tableCopies.get(run.id)!" @copy="copy"/>
              <p v-else class="warning">行格式不匹配或包含公式等不安全内容，已停用复制。</p>
            </template>
            <button type="button" v-else-if="run.output" @click="copy(run.output)">复制结果</button>
            <BrowserFollowup v-if="run.status==='succeeded' && run.output && runRule(run)?.steps[run.stepIndex]?.kind==='browser'"
              :key="run.id" :receipt="run.output" :disabled="blocked || unsaved || !!waiting" @draft="webDraft" @todo="emit('createTodo', $event)"/>
            <footer v-if="canContinue(run) && loginPrompt?.active?.id!==run.id">
              <button v-if="run.loginRequired" type="button" :disabled="blocked || !!waiting || loadingApprovals"
                @click="loginPrompt?.open(run)">处理登录</button>
              <button v-else type="button" :disabled="blocked || !!waiting || loadingApprovals" @click="continueRun(run, $event)">
                {{ run.canReconcile ? "核对原表再续填" : "从第 " + (run.stepIndex + 1) + " 步继续" }}
              </button>
            </footer>
            <template v-if="canUseInput(run, 'backgroundOnly') || canUseInput(run, 'foreground')">
              <div v-if="canUseInput(run, 'foreground')" class="input-options">
                <label class="checklabel">
                  <input type="checkbox" :disabled="approvalBlocked(run)" :checked="selectedInput(run)==='foreground'"
                    :aria-describedby="'input-'+run.id" @change="toggleForeground(run)">
                  仅本次前台输入
                </label>
              </div>
              <p :id="'input-'+run.id">
                <template v-if="selectedInput(run)==='foreground'">本次改用前台输入，仅执行当前步骤。确认后会切到目标窗口，仅在普通空文本框模拟输入，不会清空或自动补发。输入时请勿切窗或键入。完成后切回待办，保持标签页和接收人不变。</template>
                <template v-else>默认后台填写，不主动请求聚焦或切窗。无法核对目标时停止。</template>
              </p>
            </template>
            <div v-if="run.flowOffer && selectedInput(run)!=='foreground'" :id="'flow-'+run.id" class="flow-preview">
              <strong>仅本次连续执行，敏感步骤另行确认</strong>
              <ol>
                <li v-for="(line, i) in run.flowOffer.steps" :key="i">{{ line }}</li>
              </ol>
            </div>
            <footer v-if="run.status==='pending'" :class="{ flow: run.flowOffer && selectedInput(run)!=='foreground' }">
              <button type="button" :disabled="blocked || !!waiting" @click="approve(run, 'skip', $event)">跳过</button>
              <template v-if="run.flowOffer && selectedInput(run)!=='foreground'">
                <button type="button" :disabled="approvalBlocked(run)" @click="approve(run, 'step', $event)">仅执行此步</button>
                <button type="button" class="primary" :key="run.flowOffer.token" :aria-describedby="'flow-'+run.id"
                  :disabled="approvalBlocked(run)" @click="approve(run, 'flow', $event)">
                  确认执行 {{ run.flowOffer.steps.length }} 步
                </button>
              </template>
              <button v-else type="button" class="primary" :disabled="approvalBlocked(run)" @click="approve(run, 'step', $event)">
                {{ confirmationLabel(run) }}
              </button>
            </footer>
          </template>
        </AutomationHistory>
        <div v-else-if="state" class="panel-scroll">
          <p v-if="taskId && tab==='rules'">当前待办 · {{ task(taskId)?.title }}</p>
          <footer>
            <button type="button" class="primary" :disabled="blocked || !!deleting" @click="tab==='templates' ? edit(null,makeRule(null),true) : create()">
              <UiIcon name="plus" :size="16"/> {{ tab==='templates' ? '添加模板' : '添加操作' }}
            </button>
            <button v-if="tab==='templates'" type="button" :disabled="blocked || !!deleting" @click="openTransfer()">导入模板</button>
          </footer>
          <section v-if="tab==='templates'" class="builtins" aria-label="内置操作模板">
            <strong>内置模板</strong>
            <p v-if="aiHint" class="ai-setup">{{ aiHint }}</p>
            <button v-for="item in builtins" :key="item.kind" type="button" class="builtin"
              :disabled="blocked || !!deleting || !plugins" @click="useBuiltin(item.kind, $event)">
              <UiIcon :name="item.icon" :size="17"/>
              <span><strong>{{ item.name }}<small v-if="item.kind !== 'document' && aiHint" class="ai-badge">需要 AI</small></strong><small>{{ item.hint }}</small>
                <small v-if="missingFor(item.kind)" class="enable">{{ plugins ? '启用' + missingFor(item.kind) : missingFor(item.kind) }}</small>
              </span>
              <UiIcon name="chevron-right" :size="14"/>
            </button>
          </section>
          <strong v-if="tab==='templates' && rules.length">我的模板</strong>
          <p v-if="!rules.length">{{ tab==='templates' ? '选模板后可编辑副本，保存后仍需手动执行。' : '还没有设置操作，可以新增或套用模板。' }}</p>
          <article v-for="rule in rules" :key="rule.id">
            <div class="line">
              <strong>{{ rule.name }}</strong><span>{{ !rule.taskId ? '模板' : rule.enabled ? '已启用' : '已停用' }}</span>
            </div>
            <p v-if="rule.taskId">{{ task(rule.taskId)?.title || "原待办已移除" }}</p>
            <p>{{ triggerLabel(rule, task(rule.taskId)) }}{{ rule.backgroundOnly ? " · 仅后台 · 逐步确认" : "" }}</p>
            <p v-if="previewsDocument(rule) && !rule.steps.some(step => isFeishuEdit(step.kind))">请先在 Chrome 打开指定文档。后台核对原标签页，追加正文前会单独确认。</p>
            <template v-if="canRunYunxiaoTogether(rule)">
              <div :id="'yunxiao-'+rule.id" class="flow-preview">
                <strong>本次将通过 Chrome 按顺序写入以下 {{ rule.steps.length }} 项</strong>
                <div class="output">{{ rule.steps[0].url }}</div>
                <ol>
                  <li v-for="(step, index) in rule.steps" :key="index">
                    {{ index + 1 }}. {{ yunxiaoEditFieldLabel(step.field) }}<template v-if="step.field==='effort'"> · 登记日 {{ step.target }}</template>：<span class="output">{{ step.text }}</span>
                  </li>
                </ol>
                <p v-if="rule.steps.some(mayFillGoal)">若原描述首行只有「目标：」，则补全该行。否则追加到末尾。</p>
                <p v-if="rule.steps.some(step => step.field==='comment')" class="warning">评论将公开发布，可能通知相关人员。</p>
                <p>请先在 Chrome 中打开指定工作项。本次授权后不再逐步确认。若要逐步确认，请选「手动执行」。</p>
              </div>
              <button v-if="!deleting && task(rule.taskId)?.completed===false" :key="JSON.stringify(rule)" type="button" class="primary"
                :aria-describedby="'yunxiao-'+rule.id" :disabled="blocked" @click="runYunxiao(rule, $event)">授权并执行本次</button>
            </template>
            <template v-else>
              <p v-if="rule.steps.some(step => step.kind==='yunxiaoEdit')">请先在 Chrome 中打开云效工作项。后台核对原标签页，每次写入前单独确认。</p>
              <p>{{ rule.steps.map(step => actions[step.kind]).join(' → ') }}</p>
              <p v-if="rule.steps.some(step => step.kind==='feishuTable' && step.via==='chrome')">请提前打开目标表格，后台仅复用原标签页。</p>
              <p v-if="rule.steps.some(step => isFeishuEdit(step.kind))">{{ previewsDocument(rule) ? "请先在 Chrome 打开指定页面。" : "" }}手动执行时定位表格并预览差异，确认后才写入。</p>
            </template>
            <AutomationFixedCells v-if="rule.taskId && rule.steps.length===1 && rule.steps[0].kind==='feishuTable' && rule.steps[0].text"
              :rule="rule" :disabled="blocked || !!deleting" @copy="copy"/>
            <p v-if="rule.workitemId">云效 · {{ rule.workitemId }} {{ rule.requireStatus }}</p>
            <p v-if="aiHint && rule.steps.some(needsProvider)" class="ai-setup">{{ aiHint }}</p>
            <p v-if="rule.enabled && pluginIssue(plugins, rule.steps)" class="warning">{{ pluginIssue(plugins, rule.steps) }}</p>
            <p v-if="rule.enabled && (rule.trigger==='due' || rule.trigger==='followUp') && task(rule.taskId)?.completed===false">
              提前手动执行会替代本次定时操作，选择跳过也不会再自动触发。
            </p>
            <footer v-if="deleting?.id===rule.id">
              <button type="button" @click="deleting=undefined" :disabled="busy">取消</button>
              <button type="button" class="danger" :disabled="blocked" @click="$event.detail <= 1 && write(() => automation.remove(rule), '已删除')">确认删除</button>
            </footer>
            <div v-else class="buttons">
              <button type="button" :disabled="blocked || !!deleting" @click="edit(rule, rule)">编辑</button>
              <template v-if="!rule.taskId">
                <button type="button" :disabled="blocked || !!deleting" @click="create(rule)">套用</button>
                <button type="button" :disabled="blocked || !!deleting" @click="openTransfer(rule)">复制模板</button>
              </template>
              <template v-else>
                <button v-if="rule.enabled && task(rule.taskId)?.completed===false" type="button" :disabled="blocked || !!deleting || !!pluginIssue(plugins, rule.steps)" @click="start(rule, $event)">
                  {{ checkingRuleId===rule.id ? "预检中…" : previewsDocument(rule) ? "后台预览" : "手动执行" }}
                </button>
                <button v-if="!rule.steps.some(step => isFeishuEdit(step.kind))" type="button" :disabled="blocked || !!deleting" @click="edit(null, makeRule(null,rule))">存为模板</button>
              </template>
              <button type="button" class="danger" :disabled="blocked || !!deleting" @click="requestDelete(rule, $event)">删除</button>
            </div>
            <template v-if="deferredStart?.rule===rule && !deleting && task(rule.taskId)?.completed===false">
              <p>如果第 {{ deferredStart.indexes.map(i => i+1).join('、') }} 步的控件稍后才出现，可在每步执行前重新检查。仍找不到时会停止。</p>
              <button type="button" :disabled="blocked" @click="start(rule, $event, true)">逐步检查并执行</button>
            </template>
          </article>
        </div>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
.actions-center {
  width: min(420px, calc(100% - 16px)); padding: 10px 12px 12px; border-radius: var(--radius-panel);
  border: 1px solid var(--outline); background: var(--surface); color: var(--text);
  box-shadow: var(--shadow); font-size: 13px; overflow-wrap: anywhere;
}
.actions-center[open] { display: flex; flex-direction: column; gap: 7px; }
.actions-center.confirming { max-width: calc(100% - 28px); width: 326px; padding: 16px; gap: 10px; }
.confirming > header { color: var(--warning); }
.confirming .message { gap: 16px; }
.confirming .message p { font-size: 13px; }
header, .line, .buttons { display: flex; align-items: center; gap: 6px; }
header { color: var(--muted); }
header button { width: 30px; height: 30px; }
header button.draft { flex: none; width: auto; padding-inline: 4px; font-size: 12px; white-space: nowrap; color: var(--brand-ink); }
@media (max-width: 355px) {
  header { gap: 4px; }
  header > svg.ui-icon { display: none; }
  header button.draft { padding-inline: 3px; }
}
h2 { flex: 1; font-size: 17px; font-weight: 620; color: var(--text); margin: 0; }
.editor-frame { display: contents; }
.actions-center .builtins { gap: 0; }
.builtin {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px;
  text-align: left; padding: 8px 3px; color: var(--muted); border: 0; background: transparent;
}
.builtin + .builtin { border-top: 1px solid var(--line); }
.builtin span { display: grid; min-width: 0; gap: 2px; color: var(--text); }
.builtin small { font-size: 12px; line-height: 1.4; color: var(--muted); }
.builtin .enable { color: var(--brand-ink); }
.builtin .ai-badge { margin-left: 6px; font-weight: 400; white-space: nowrap; }
.actions-center :deep(.ai-setup) { color: var(--warning); line-height: 1.5; }
.body { min-height: 0; display: flex; flex-direction: column; gap: 8px; }
nav button:first-child { flex: 1.55; }
.actions-center :deep(.panel-scroll) { display: block; overflow-y: auto; padding: 3px; }
.actions-center :deep(.panel-scroll > * + *) { margin-top: 9px; }
.actions-center :deep(section), article {
  display: grid; grid-template-columns: minmax(0,1fr); gap: 8px; padding: 5px 2px;
}
.actions-center :deep(* + :is(section, article)), .actions-center :deep(.link) {
  border-top: 1px solid var(--line); padding-top: 9px;
}
.actions-center :deep(label:not(.checklabel)) { display: grid; gap: 4px; min-width: 0; }
.actions-center :deep(textarea) { resize: vertical; min-height: 52px; }
.actions-center :deep(summary) { color: var(--brand-ink); cursor: pointer; }
:where(.actions-center) :deep(p) { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
.actions-center :deep(.panel-error) { color: var(--danger); max-height: 16vh; overflow: auto; }
.actions-center > .panel-error { flex-shrink: 0; max-height: 22vh; }
.notice { color: var(--brand-ink); }
p.warning { color: var(--warning); }
.line { justify-content: space-between; align-items: start; }
.line strong, .empty-runs strong { font-size: 14px; }
.line span { flex: none; color: var(--muted); font-size: 12px; }
.actions-center p.run-reason { background: var(--error-surface); color: var(--danger); border-radius: var(--radius-group); padding: 7px; white-space: pre-wrap; user-select: text; }
.input-options { display: flex; flex-wrap: wrap; gap: 6px; }
.input-options .checklabel { gap: 3px; font-size: 12px; }
.input-options input { margin: 0; }
.flow-preview { display: grid; gap: 4px; padding: 8px; border-radius: var(--radius-group); background: var(--subtle); font-size: 12px; }
.flow-preview ol { display: grid; gap: 3px; list-style: none; margin: 0; padding: 0; user-select: text; }
.check-error { color: var(--danger); font-size: 12px; line-height: 1.48; }
.output { white-space: pre-wrap; user-select: text; }
.buttons { flex-wrap: wrap; }
.buttons button { font-size: 12px; padding: 5px 8px; }
.danger { color: var(--danger); }
.actions-center :deep(footer) { display: flex; gap: 7px; }
.actions-center :deep(footer button) { flex: 1; min-height: 32px; }
.actions-center :deep(footer button:not(.primary)) { background: var(--soft); }
.actions-center footer.flow button { flex: auto; padding: 6px 4px; font-size: 12px; }
.actions-center footer.flow button.primary { flex-grow: 2; }
.message { display: grid; }
.empty-runs { display: grid; justify-items: center; text-align: center; gap: 10px; padding: 17px 7px; }
.empty-runs svg { color: var(--muted); }
</style>
