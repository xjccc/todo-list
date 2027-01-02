<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { desktop } from "./desktop";
import { updateBusy, type UpdateStatus } from "./update";
import UiIcon from "./UiIcon.vue";

const testBuild: string = import.meta.env.VITE_TEST_BUILD;
const props = defineProps<{
  status: UpdateStatus | null;
  installationBlocked: boolean;
  backupBusy?: boolean;
}>();
const emit = defineEmits<{
  changed: [status: UpdateStatus];
  backup: [kind: "export" | "pick" | "snapshots", trigger: HTMLElement];
  installPending: [pending: boolean];
}>();

const backupActions = [
  { id: "export", icon: "download", label: "导出备份" },
  { id: "pick", icon: "upload", label: "从文件恢复" },
  { id: "snapshots", icon: "layers", label: "本机快照" },
] as const;
type UpdateRequest = "check" | "download" | "install" | "autoCheck";
const requested = ref<UpdateRequest | null>(null);
const cancelling = ref(false);
const issue = ref("");
const updateHeading = ref<HTMLElement>();
const backupArea = ref<HTMLElement>();

function focusBackup() {
  const area = backupArea.value;
  if (!area) return;
  area.scrollIntoView({ block: "start" });
  area.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
}
defineExpose({ focusBackup });
const quickEntryWarning = "请先处理快速录入窗，再安装更新";
const busy = computed(() => requested.value !== null || cancelling.value || updateBusy(props.status));
const canCancel = computed(() => ["checking", "downloading", "available", "ready"].includes(props.status?.phase ?? "idle"));
const installing = computed(() => props.status?.phase === "installing" || requested.value === "install");
const installBlocked = computed(() => props.installationBlocked || props.backupBusy || props.status?.quickEntryBlocked);
const percentage = computed(() => props.status?.total
  ? Math.min(100, Math.round(props.status.received / props.status.total * 100))
  : null);
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + " MB";

// Keep a native rejection until the next authoritative poll takes over the warning.
watch(() => props.status, () => {
  if (issue.value === quickEntryWarning) issue.value = "";
});

async function run(request: UpdateRequest, task: () => Promise<UpdateStatus>) {
  if (busy.value) return;
  requested.value = request;
  if (request === "install") emit("installPending", true);
  issue.value = "";
  try {
    emit("changed", await task());
    if (request === "check") {
      await nextTick();
      if (document.activeElement === document.body) updateHeading.value?.focus();
    }
  } catch (error) {
    issue.value = error instanceof Error ? error.message : String(error);
  } finally {
    requested.value = null;
    if (request === "install") emit("installPending", false);
  }
}

async function setAutoCheck(event: Event) {
  const checkbox = event.currentTarget as HTMLInputElement;
  await run("autoCheck", () => desktop.setAutoCheck(checkbox.checked));
  checkbox.checked = props.status?.autoCheck ?? false;
}

async function cancel() {
  if (cancelling.value || !canCancel.value || installing.value) return;
  cancelling.value = true;
  issue.value = "";
  try { emit("changed", await desktop.cancelUpdate()); }
  catch (error) { issue.value = String(error); }
  finally { cancelling.value = false; }
}

function download() {
  const version = props.status?.offer?.version;
  if (version && props.status?.phase === "available") void run("download", () => desktop.downloadUpdate(version));
}

function install() {
  const version = props.status?.offer?.version;
  if (!version || props.status?.phase !== "ready" || installBlocked.value) return;
  void run("install", () => desktop.installUpdate(version));
}
</script>

<template>
  <div class="about-update" aria-label="关于与更新">
    <section v-if="status?.enabled && (canCancel || status.phase === 'installing')" class="update-flow" aria-label="应用更新">
      <header ref="updateHeading" class="about-heading" tabindex="-1">
        <template v-if="status.phase === 'checking'">
          <span class="update-icon round"><UiIcon name="refresh" :size="28" /></span>
          <h3>正在检查更新…</h3>
        </template>
        <template v-else-if="status.phase === 'available'">
          <span class="update-icon"><UiIcon name="download" :size="28" /></span>
          <h3>发现新版本 {{ status.offer?.version }}</h3>
          <p v-if="status.offer" class="muted">发布于 {{ status.offer.publishedAt.slice(0,10) }}</p>
        </template>
        <template v-else-if="status.phase === 'downloading'">
          <span class="update-icon round"><UiIcon name="down" :size="28" /></span>
          <h3>正在下载<span v-if="percentage !== null" class="percentage">{{ percentage }}%</span></h3>
        </template>
        <template v-else>
          <UiIcon name="shield-check" class="verified-icon" :size="46" />
          <h3>{{ installing ? '正在备份并安装' : '已验证，准备安装' }}</h3>
        </template>
        <p class="muted">当前版本 {{ status.currentVersion }}<span v-if="status.offer && status.phase !== 'available'"> → {{ status.offer.version }}</span></p>
      </header>
      <div v-if="status.phase === 'available' && status.offer?.notes" class="update-note">
        <strong>更新说明</strong>
        <p class="update-notes" tabindex="0">{{ status.offer.notes }}</p>
      </div>
      <div v-if="status.phase === 'downloading'" role="status" class="update-progress">
        <progress :value="percentage ?? undefined" max="100" aria-label="更新下载进度"></progress>
        <p><template v-if="!status.total">已下载 </template>{{ mb(status.received) }}<template v-if="status.total"> / {{ mb(status.total) }}</template></p>
        <p class="muted">下载后校验数字签名和版本。</p>
      </div>
      <p v-if="status.message || status.phase === 'ready'" role="status">{{ status.message || '更新包签名及版本已验证。' }}</p>
      <template v-if="status.phase === 'ready' && !installing">
        <p class="update-note update-hint"><UiIcon name="layers" :size="20" />安装前先备份完整的本机数据库。安装完成后将重启应用。</p>
        <p v-if="status.quickEntryBlocked" class="panel-error update-hint" role="alert"><UiIcon name="alert" />{{ quickEntryWarning }}</p>
        <p v-else-if="installBlocked" class="panel-error update-hint" role="alert"><UiIcon name="alert" />还有未提交的待办、设置或正在保存的内容，请先完成处理。</p>
      </template>
      <div v-if="canCancel" class="update-actions">
        <button v-if="status.phase === 'available'" class="primary" type="button" :disabled="busy || !status.offer" @click="download">确认下载</button>
        <button v-if="status.phase === 'ready'" class="primary" type="button" :disabled="busy || installBlocked || !status.offer" @click="install">确认备份、安装并重启</button>
        <button type="button" :disabled="cancelling || installing" @click="cancel">取消更新</button>
      </div>
    </section>
    <header v-else class="about-heading app-identity">
      <img src="/checklist.png" width="52" height="52" alt="">
      <h3>待办清单</h3>
      <p class="muted">当前版本 {{ status?.currentVersion ?? '未读取' }}<span v-if="testBuild" class="build-id">{{ testBuild }}</span></p>
    </header>

    <p v-if="issue" class="panel-error update-hint" role="alert">
      <UiIcon name="alert" />{{ issue }}
      <button type="button" aria-label="关闭错误提示" @click="issue = ''"><UiIcon name="x" :size="15" /></button>
    </p>
    <p v-if="status?.backupName" class="muted">升级备份 {{ status.backupName }}</p>
    <div class="about-details">
      <details>
        <summary class="about-row"><UiIcon name="info" />关于待办清单<UiIcon name="chevron-right" :size="16" /></summary>
        <p class="muted">正式版发布在 GitHub Releases。检查更新不会上传待办、密钥或本机文件。</p>
      </details>
      <label v-if="status" class="about-row checklabel update-switch">
        <UiIcon name="refresh" />每次启动时后台检查更新
        <input type="checkbox" class="switch" :checked="status.autoCheck" :disabled="!status.enabled || busy" @change="setAutoCheck">
      </label>
    </div>
    <p v-if="!status" role="status" class="muted update-note">暂无法读取更新状态，日常待办仍可离线使用。</p>
    <p v-else-if="!status.enabled" class="update-note update-hint" role="status"><UiIcon name="info" />{{ status.reason || '应用内更新未启用' }}</p>
    <template v-else-if="status.phase !== 'ready' && !updateBusy(status)">
      <p v-if="status.message && !canCancel" class="update-hint" :role="status.phase === 'failed' ? 'alert' : 'status'"
        :class="status.phase === 'failed' ? 'panel-error' : 'muted'">
        <UiIcon :name="status.phase === 'failed' ? 'alert' : 'info'" />{{ status.message }}
      </p>
      <button type="button" class="wide check-update" :disabled="busy" @click="run('check', desktop.checkUpdate)">
        {{ requested === 'check' ? '正在检查…' : '检查更新' }}
      </button>
    </template>

    <section ref="backupArea" class="backup-section" aria-label="备份与恢复">
      <h3>备份与恢复</h3>
      <button v-for="action in backupActions" :key="action.id" class="about-row" type="button"
        :disabled="backupBusy || installing" @click="emit('backup', action.id, $event.currentTarget as HTMLButtonElement)">
        <UiIcon :name="action.icon" />{{ action.label }}<UiIcon name="chevron-right" :size="16" />
      </button>
    </section>
  </div>
</template>

<style scoped>
.about-update, .update-flow { display: flex; flex-direction: column; gap: 12px; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.about-update { flex: none; padding: 2px 4px 8px; }
.about-heading { display: grid; justify-items: center; text-align: center; gap: 3px; padding: 8px 0 5px; }
.app-identity {
  grid-template-columns: auto minmax(0, 1fr); align-items: center; justify-items: start;
  text-align: left; column-gap: 12px; row-gap: 0; padding-inline: 5px;
}
.app-identity img { grid-row: span 2; }
.build-id { display:block; }
.about-heading h3 { font-size: 19px; font-weight: 650; }
.about-heading p { font-size: 13px; font-variant-numeric: tabular-nums; }
.about-details, .backup-section { border-top: 1px solid var(--hairline); }
.about-update .about-row { display: flex; align-items: center; gap: 10px; padding: 10px 6px; min-height: 44px; font-size: 14px; font-weight: 500; }
.about-row > :last-child { margin-left: auto; }
.about-row > svg { color: var(--muted); }
.about-update summary { list-style: none; border-radius: 9px; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
summary:hover { background: var(--soft); }
details[open] { background: var(--field); border-radius: 10px; margin-block: 6px; }
details[open] summary { background: transparent; }
summary:focus-visible, .update-notes:focus-visible, .about-heading:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.about-heading:focus-visible { outline-offset: -2px; border-radius: 12px; }
details[open] summary > :last-child { transform: rotate(90deg); }
details p.muted { padding: 0 12px 12px 34px; line-height: 1.6; text-wrap: pretty; }
.about-update .update-switch { border-top: 1px solid var(--line); cursor: pointer; }
.about-update .check-update, .update-actions button { border-radius: 11px; min-height: 39px; padding: 8px 12px; font-size: 14px; font-weight: 600; }
.check-update, .update-actions button:not(.primary) { background: var(--subtle); border: 1px solid var(--outline); box-shadow: var(--control-shadow); }
.check-update:enabled:hover, .update-actions button:not(.primary):enabled:hover { background: var(--hover); border-color: var(--tint-line); }
.about-update .check-update { margin-top: -5px; }
.backup-section { margin-top: 3px; padding-top: 12px; }
.backup-section h3 { margin: 0 0 7px 5px; font-size: 15px; font-weight: 620; }
.about-update .backup-section button {
  width: 100%; background: transparent; border: 0; border-radius: 10px; text-align: left;
}
.backup-section .about-row > svg:first-child { color: var(--brand-ink); }
.about-update .backup-section button:focus-visible { outline-offset: -2px; background: var(--brand-soft); }
.about-update .backup-section button:hover:not(:disabled) { background: var(--hover); }

.update-flow { min-height: min(310px, 65vh); padding-bottom: 6px; }
.update-flow .about-heading { gap: 4px; }
.update-icon { display: grid; place-items: center; width: 52px; height: 52px; margin-bottom: 6px; border-radius: 16px; color: var(--brand-ink); background: var(--brand-soft); border: 1px solid var(--hairline); box-shadow: var(--control-shadow); }
.update-icon.round { border-radius: 50%; }
.verified-icon { color: var(--brand-ink); }
.update-note { padding: 11px 12px; background: var(--subtle); border: 1px solid var(--outline); border-radius: 12px; }
.update-notes { padding-inline-end: 10px; margin-top: 6px; white-space: pre-wrap; max-height: 22vh; overflow-y: auto; scrollbar-width: thin; }
.update-hint { display: flex; align-items: center; gap: 9px; }
.update-hint button { flex: none; margin-left: auto; }
.percentage { margin-left: .35em; font-variant-numeric: tabular-nums; }
.update-hint:not(.panel-error) svg { color: var(--brand-ink); }
.update-progress { display: grid; gap: 6px; text-align: center; font-variant-numeric: tabular-nums; }
.update-progress progress { width: 100%; height: 16px; accent-color: var(--accent-fill); border-radius: 20px; }
@media (forced-colors: none) {
  .update-progress progress { appearance: none; background: var(--soft); border: 1px solid var(--line); overflow: hidden; }
  progress::-webkit-progress-bar { background: transparent; }
  progress::-webkit-progress-value { border-radius: 20px; background: var(--brand); }
  .update-progress progress:indeterminate {
    background-image: linear-gradient(90deg, transparent 25%, var(--brand) 50%, transparent 75%);
    background-position: 50% 0;
  }
}
@media (forced-colors: none) and (prefers-reduced-motion: no-preference) {
  progress:indeterminate { background-size: 200% 100%; animation: download-activity 1.6s linear infinite; }
}
@keyframes download-activity {
  from { background-position: 150% 0; }
  to { background-position: -50% 0; }
}
.update-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: auto; }
.update-actions button { flex: 1 0 auto; padding-inline: 9px; }
.update-actions .primary { flex-grow: 2; }
@media (max-height: 390px) {
  .about-update, .update-flow { gap: 8px; }
  .about-heading { padding-block: 0; }
  .about-heading img { width: 46px; height: 46px; }
  .about-heading h3 { font-size: 16px; }
  .about-update .about-row { min-height: 36px; padding-block: 7px; }
  .update-icon, .verified-icon { width: 36px; height: 36px; margin-bottom: 0; }
  .update-note { padding: 8px 9px; }
}
@media (forced-colors: active) {
  .update-progress progress { border: 1px solid CanvasText; }
}
</style>
