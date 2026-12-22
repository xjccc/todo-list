<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import DateControl from "./DateControl.vue";
import TaskRow from "./TaskRow.vue";
import { desktop } from "./desktop";
import type { WindowMaterial } from "./desktop";
import { isCompositionKey, localDay, nextDay, operationId, unfinished } from "./tasks";
import type { Backup, Mutation, Snapshot, Task } from "./tasks";

interface Pending {
  id: string;
  operation: Mutation;
  done: () => void;
}

const available = desktop.available();
const tasks = ref<Task[]>([]);
const today = ref(localDay());
const view = ref<"all" | "today">("all");
const showCompleted = ref(false);
const input = ref<HTMLInputElement>();
const draft = ref("");
const draftDate = ref<string | null>(today.value);
const customDraftDate = ref(false);
const composing = ref(false);
const loaded = ref(false);
const loading = ref(false);
const busy = ref(false);
const pending = shallowRef<Pending | null>(null);
const issue = ref("");
const notice = ref("");
const undo = shallowRef<Mutation | null>(null);
const pinned = ref(false);
const nativeMaterial = ref<WindowMaterial>("opaque");
const preferenceKey = "todo-window-opaque-content-v1";
const opaqueContent = ref(false);
try { opaqueContent.value = localStorage.getItem(preferenceKey) === "yes"; }
catch { /* A blocked preference store must not block the checklist. */ }
const effectiveMaterial = computed(() => opaqueContent.value ? "opaque" : nativeMaterial.value);

function toggleOpaqueContent() {
  opaqueContent.value = !opaqueContent.value;
  try { localStorage.setItem(preferenceKey, opaqueContent.value ? "yes" : "no"); }
  catch { /* The current window still uses the selected preference. */ }
  menu.value = false;
}
const menu = ref(false);
const snapshots = ref<Snapshot[]>([]);
const showSnapshots = ref(false);
const restorePreview = shallowRef<Backup | null>(null);

const locked = computed(() => !loaded.value || loading.value || busy.value || pending.value !== null || restorePreview.value !== null);
const visible = computed(() => unfinished(tasks.value, today.value, view.value));
const allCount = computed(() => tasks.value.filter((task) => !task.completed).length);
const todayCount = computed(() => unfinished(tasks.value, today.value, "today").length);
const completed = computed(() => tasks.value.filter((task) => task.completed));
let clock: number | undefined;

function refreshDay() {
  const current = localDay();
  today.value = current;
  // The default date follows local midnight even if an unrelated save is
  // waiting for a receipt. A submitted operation retains its captured date.
  if (!customDraftDate.value && !pending.value) draftDate.value = current;
}

function focusInput() { nextTick(() => input.value?.focus()); }

async function load() {
  if (!available || loading.value) return;
  loading.value = true;
  issue.value = "";
  try {
    tasks.value = await desktop.tasks();
    loaded.value = true;
    try { pinned.value = await desktop.pin(); }
    catch (error) { issue.value = String(error); }
    await readMaterial();
  } catch (error) {
    loaded.value = false;
    issue.value = String(error);
  } finally {
    loading.value = false;
  }
  if (loaded.value) focusInput();
}

async function readMaterial() {
  if (!available) return;
  try {
    const material = await desktop.material();
    nativeMaterial.value = material === "liquidGlass" || material === "vibrancy" || material === "mica"
      ? material : "opaque";
  } catch {
    nativeMaterial.value = "opaque";
  }
}

function onFocus() {
  refreshDay();
  // A WebView may start before native setup completes; re-read on show/focus.
  void readMaterial();
  if (loaded.value && !locked.value && document.activeElement === document.body) focusInput();
}

onMounted(() => {
  clock = window.setInterval(refreshDay, 1000);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", refreshDay);
  void load();
});
onBeforeUnmount(() => {
  window.clearInterval(clock);
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", refreshDay);
});

async function retry() {
  const request = pending.value;
  if (!request || busy.value) return;
  busy.value = true;
  issue.value = "";
  try {
    tasks.value = await desktop.mutate(request.id, localDay(), request.operation);
    pending.value = null;
    refreshDay();
    request.done();
  } catch (error) {
    issue.value = String(error);
  } finally {
    busy.value = false;
  }
}

function mutate(operation: Mutation, done: () => void = () => {}) {
  if (locked.value) return;
  refreshDay();
  pending.value = {
    id: operationId(), operation, done: () => {
      undo.value = null;
      notice.value = "";
      done();
    },
  };
  void retry();
}

function create(event: KeyboardEvent) {
  if (isCompositionKey(event, composing.value)) return;
  event.preventDefault();
  const title = draft.value.trim();
  if (!title || locked.value) return;
  refreshDay();
  mutate({ type: "create", id: operationId(), title, dueDate: draftDate.value }, () => {
    draft.value = "";
    customDraftDate.value = false;
    draftDate.value = today.value;
    focusInput();
  });
}

function postpone(task: Task, dueDate: string | null) {
  if (task.dueDate === dueDate) return;
  const moved = view.value === "today" && (dueDate === null || dueDate > today.value);
  mutate({ type: "reschedule", id: task.id, dueDate }, () => {
    if (moved && !task.completed) {
      notice.value = dueDate === nextDay(today.value) ? "已移至明天" : dueDate ? `已移至 ${dueDate}` : "已移至无日期";
      undo.value = { type: "reschedule", id: task.id, dueDate: task.dueDate };
    }
  });
}

function remove(task: Task) {
  mutate({ type: "delete", id: task.id }, () => {
    notice.value = "已删除";
    undo.value = { type: "undoDelete", task: { ...task } };
  });
}

function undoLast() {
  if (!undo.value) return;
  mutate(undo.value, () => { notice.value = "已撤销"; });
}

async function togglePin() {
  if (locked.value) return;
  busy.value = true;
  issue.value = "";
  try { pinned.value = await desktop.setPin(!pinned.value); }
  catch (error) { issue.value = String(error); }
  finally { busy.value = false; }
}

async function backupAction(action: "export" | "pick" | "snapshots" | number) {
  if (locked.value) return;
  menu.value = false;
  busy.value = true;
  issue.value = "";
  try {
    if (action === "export") {
      if (await desktop.exportBackup()) notice.value = "已导出本机备份";
    } else if (action === "snapshots") {
      snapshots.value = await desktop.snapshots();
      showSnapshots.value = true;
    } else {
      restorePreview.value = action === "pick" ? await desktop.pickBackup() : await desktop.snapshot(action);
      if (restorePreview.value) showSnapshots.value = false;
    }
  } catch (error) { issue.value = String(error); }
  finally { busy.value = false; }
}

function confirmRestore() {
  if (!restorePreview.value || busy.value || pending.value) return;
  const backup = restorePreview.value;
  restorePreview.value = null;
  mutate({ type: "restore", backup }, () => {
    notice.value = "已恢复；原清单已备份至本机快照";
    showCompleted.value = false;
    view.value = "all";
  });
}
</script>

<template>
  <main class="todo" :data-material="effectiveMaterial">
    <header class="header">
      <h1>待办清单</h1>
      <div class="settings">
        <button type="button" class="pin" :class="{ active: pinned }" :aria-pressed="pinned" :disabled="locked" @click="togglePin">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 5 5-4 2-3 5-2 1-4-4 1-2 5-3zM10 14l-6 6"/></svg>
          {{ pinned ? '已置顶' : '置顶' }}
        </button>
        <button type="button" class="more" aria-label="更多设置" :aria-expanded="menu" :disabled="locked" @click="menu = !menu">···</button>
      </div>
    </header>
    <div v-if="menu" class="settings-menu">
      <button type="button" :disabled="locked" @click="backupAction('export')">导出备份</button>
      <button type="button" :disabled="locked" @click="backupAction('pick')">从文件恢复</button>
      <button type="button" :disabled="locked" @click="backupAction('snapshots')">本机快照</button>
      <button v-if="nativeMaterial !== 'opaque'" type="button" :aria-pressed="opaqueContent" :disabled="locked" @click="toggleOpaqueContent">{{ opaqueContent ? '使用系统材质' : '不透明内容' }}</button>
    </div>
    <nav aria-label="清单视图" class="tabs">
      <button type="button" :class="{ selected: view === 'all' }" :aria-pressed="view === 'all'" :disabled="locked" @click="view = 'all'">全部 <span>{{ allCount }}</span></button>
      <button type="button" :class="{ selected: view === 'today' }" :aria-pressed="view === 'today'" :disabled="locked" @click="view = 'today'">今天 <span>{{ todayCount }}</span></button>
    </nav>
    <div v-if="!available" class="banner" role="status">浏览器只读预览。请在桌面应用中使用本机 SQLite 清单。</div>
    <div v-else-if="loading" class="banner" role="status">正在读取本机清单…</div>
    <div v-if="issue" class="banner error" role="alert">
      <div>保存或读取失败：{{ issue }}</div>
      <button v-if="pending" type="button" :disabled="busy" @click="retry">重试保存</button>
      <button v-else-if="!loaded" type="button" :disabled="loading" @click="load">重新读取</button>
      <button v-else type="button" @click="issue = ''">关闭</button>
    </div>
    <div v-if="notice" class="banner notice" role="status">
      <span>{{ notice }}</span>
      <button v-if="undo" type="button" :disabled="locked" @click="undoLast">撤销</button>
      <button v-else type="button" @click="notice = ''">关闭</button>
    </div>
    <div v-if="showSnapshots" class="dialog" aria-label="本机快照">
      <h2>本机快照（最近 7 份）</h2>
      <p v-if="snapshots.length === 0">还没有快照。</p>
      <div v-for="snapshot in snapshots" :key="snapshot.id" class="snapshot-row">
        <span>{{ snapshot.day }} · {{ snapshot.kind === 'daily' ? '每日' : '恢复前' }}</span>
        <button type="button" :disabled="locked" @click="backupAction(snapshot.id)">查看并恢复</button>
      </div>
      <button type="button" @click="showSnapshots = false">关闭</button>
    </div>
    <div v-if="restorePreview" class="dialog" aria-label="确认恢复">
      <h2>恢复 {{ restorePreview.tasks.length }} 条任务？</h2>
      <p>将替换当前 {{ tasks.length }} 条任务。恢复前会先备份现有清单；失败时保留原数据。</p>
      <div class="actions">
        <button type="button" @click="restorePreview = null">取消</button>
        <button type="button" class="primary" :disabled="busy" @click="confirmRestore">确认替换</button>
      </div>
    </div>
    <section class="new-task" aria-label="添加待办">
      <span class="plus" aria-hidden="true">+</span>
      <input ref="input" v-model="draft" aria-label="添加待办" placeholder="添加待办" maxlength="2000" :disabled="locked"
        @keydown.enter="create" @compositionstart="composing = true" @compositionend="composing = false" />
      <DateControl :value="draftDate" :today="today" :disabled="locked" label="新任务日期"
        @change="draftDate = $event; customDraftDate = true" />
    </section>
    <section class="list-area" aria-label="待办任务" :aria-busy="busy">
      <ul class="task-list">
        <TaskRow v-for="task in visible" :key="task.id" :task="task" :today="today" :locked="locked"
          @rename="(title, done) => mutate({ type: 'rename', id: task.id, title }, done)"
          @reschedule="postpone(task, $event)" @complete="mutate({ type: 'complete', id: task.id, completed: $event })"
          @remove="remove(task)" />
      </ul>
      <p v-if="loaded && visible.length === 0" class="empty">{{ view === 'today' ? '今天没有未完成的待办。' : '还没有未完成的待办。' }}</p>
      <button type="button" class="completed-toggle" :aria-expanded="showCompleted" :disabled="locked" @click="showCompleted = !showCompleted">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="showCompleted ? 'm5 7.5 5 5 5-5' : 'm7.5 5 5 5-5 5'"/></svg> 已完成 {{ completed.length }}
      </button>
      <ul v-if="showCompleted" class="task-list" aria-label="已完成任务">
        <TaskRow v-for="task in completed" :key="task.id" :task="task" :today="today" :locked="locked"
          @rename="(title, done) => mutate({ type: 'rename', id: task.id, title }, done)"
          @reschedule="postpone(task, $event)" @complete="mutate({ type: 'complete', id: task.id, completed: $event })"
          @remove="remove(task)" />
      </ul>
    </section>
    <footer class="footer">{{ busy ? '正在处理…' : pending ? '等待重试' : loaded ? '本机保存 · 无需联网' : '桌面待办清单' }}</footer>
  </main>
</template>

<style>
:root {
  color-scheme: light dark;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
  font-synthesis: none;
  -webkit-font-smoothing: antialiased;
  font-size: 14px;
  --text: #202c39;
  --muted: #394e60;
  --accent: #005b61;
  --accent-fill: #096f75;
  --accent-text: #ffffff;
  --base: #f4f7fa;
  --glass: rgba(243, 248, 252, .84);
  --vibrant: rgba(243, 248, 252, .88);
  --mica: rgba(243, 248, 252, .9);
  --surface: #f8fbfd;
  --soft: rgba(55, 85, 110, .075);
  --field: rgba(255, 255, 255, .38);
  --segment: rgba(255, 255, 255, .86);
  --line: rgba(63, 82, 103, .20);
  --control-border: #536c7a;
  --edge: rgba(255, 255, 255, .66);
  --focus: #097c83;
  --danger: #922f25;
  --error-surface: #fceee9;
  --hover: rgba(44, 90, 109, .08);
  color: var(--text);
  background: transparent;
}
* { box-sizing: border-box; }
html, body, #app { width: 100%; min-width: 0; height: 100%; margin: 0; background: transparent; }
button, input, textarea { font: inherit; color: inherit; }
button { border: 0; border-radius: 8px; background: transparent; cursor: pointer; }
button:disabled, input:disabled, textarea:disabled { cursor: default; opacity: .55; }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
button:not(:disabled):hover { background-color: var(--hover); }
input, textarea { min-width: 0; border: 0; border-radius: 6px; background: transparent; }
input::placeholder { color: var(--muted); }
.todo {
  display: flex; flex-direction: column; gap: 10px; height: 100vh; min-height: 0; min-width: 0;
  color: var(--text); background: var(--base); padding: 15px 14px 9px;
}
/* A real desktop material sits behind the transparent WebView. No CSS wallpaper
   or backdrop blur is used to imitate macOS on unsupported platforms. */
.todo[data-material="liquidGlass"] { background: var(--glass); }
.todo[data-material="vibrancy"] { background: var(--vibrant); }
.todo[data-material="mica"] { background: var(--mica); }
.header { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-height: 33px; }
h1 { margin: 0; font-size: 21px; font-weight: 680; letter-spacing: -.025em; line-height: 1.2; }
.settings { display: flex; align-items: center; gap: 6px; }
.pin {
  display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
  color: var(--text); padding: 7px 10px; background: var(--field);
  border: 1px solid var(--edge); border-radius: 11px; font-size: 12px;
}
.pin.active, .primary { color: var(--accent-text); background: var(--accent-fill); border-color: transparent; }
.pin.active:hover:not(:disabled), .primary:hover:not(:disabled) { background: var(--accent-fill); box-shadow: inset 0 0 0 1px var(--edge); }
.more { width: 28px; height: 30px; color: var(--muted); padding: 1px 4px; font-size: 21px; font-weight: 700; line-height: 1; }
.settings-menu { display: flex; gap: 5px; flex-wrap: wrap; justify-content: flex-end; }
.settings-menu button, .dialog button { background: var(--soft); border: 1px solid var(--line); padding: 7px; font-size: 12px; }
.dialog .primary { color: var(--accent-text); background: var(--accent-fill); border-color: transparent; }
.tabs {
  display: inline-flex; align-self: flex-start; align-items: center; gap: 2px; flex-shrink: 0;
  border-radius: 13px; border: 1px solid var(--edge); padding: 3px;
  background: var(--soft);
}
.tabs button { min-width: 80px; color: var(--muted); border: 1px solid transparent; border-radius: 10px; padding: 6px 9px; font-size: 14px; line-height: 1.15; white-space: nowrap; }
.tabs button.selected {
  color: var(--accent); font-weight: 670; background: var(--segment);
  border-color: var(--edge); box-shadow: 0 1px 2px rgba(30, 45, 60, .10);
}
.tabs span { font-variant-numeric: tabular-nums; margin-left: 2px; }
.new-task {
  display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 6px;
  min-height: 42px; padding: 6px 9px; align-items: start;
  border-radius: 12px; background: var(--field); border: 1px solid var(--edge);
  box-shadow: inset 0 0 0 1px var(--soft);
}
.plus { margin-left: 2px; font-size: 23px; line-height: 29px; font-weight: 500; color: var(--accent); }
.new-task > input { height: 30px; width: 100%; padding: 5px 1px; }
.new-task .date-button { padding-inline: 8px; border-radius: 8px; background: var(--soft); }
.list-area { overflow-y: auto; min-height: 0; flex: 1; scrollbar-gutter: stable; }
.task-list { padding: 0; margin: 0; list-style: none; }
.completed-toggle { display: flex; align-items: center; gap: 7px; width: 100%; padding: 10px 3px; text-align: left; color: var(--muted); font-size: 13px; font-weight: 550; }
.empty { color: var(--muted); padding: 14px 0; font-size: 13px; }
.footer { color: var(--muted); font-size: 11px; font-weight: 500; flex-shrink: 0; text-align: center; margin-top: auto; }
.banner { padding: 8px 9px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); color: var(--text); font-size: 12px; overflow-wrap: anywhere; }
.banner.error { color: var(--danger); background: var(--error-surface); }
.banner button { padding: 4px 8px; background: var(--soft); color: var(--accent); font-weight: 650; }
.notice { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dialog { border: 1px solid var(--line); background: var(--surface); padding: 9px; border-radius: 11px; max-height: 45vh; overflow: auto; flex-shrink: 0; }
.dialog h2 { font-size: 14px; margin: 0 0 5px; font-weight: 650; }
.dialog p { margin: 5px 0 10px; color: var(--muted); font-size: 12px; line-height: 1.6; }
.actions { display: flex; justify-content: flex-end; gap: 5px; }
.snapshot-row { display: flex; align-items: center; justify-content: space-between; gap: 5px; font-size: 12px; padding: 4px 0; }
@media (prefers-color-scheme: dark) {
  :root {
    --text: #edf2f8;
    --muted: #bac8d4;
    --accent: #a1eef0;
    --accent-fill: #237e84;
    --accent-text: #ffffff;
    --base: #202b35;
    --glass: rgba(28, 40, 51, .88);
    --vibrant: rgba(28, 40, 51, .89);
    --mica: rgba(28, 40, 51, .93);
    --surface: #273540;
    --soft: rgba(199, 224, 242, .075);
    --field: rgba(209, 230, 246, .065);
    --segment: rgba(209, 230, 246, .09);
    --line: rgba(213, 232, 247, .23);
    --control-border: #b0c1cf;
    --edge: rgba(222, 237, 249, .18);
    --focus: #75d9de;
    --danger: #ffc0ad;
    --error-surface: #422c2f;
    --hover: rgba(205, 225, 242, .07);
  }
}
@media (prefers-contrast: more), (prefers-reduced-transparency: reduce) {
  .todo[data-material] { background: var(--base); }
  .tabs, .new-task, .pin { border-color: var(--control-border); }
  button:disabled, input:disabled, textarea:disabled { opacity: .75; }
}
@media (forced-colors: active) {
  .todo[data-material] { background: Canvas; color: CanvasText; }
  .tabs, .new-task, .pin, .banner, .dialog { border: 1px solid CanvasText; }
  .tabs button.selected, .pin.active { border-color: Highlight; outline: 1px solid Highlight; }
}
</style>
