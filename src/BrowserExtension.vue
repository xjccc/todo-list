<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from "vue";
import { browserLabels, newerThan, prepareExtension, readExtensionStatus, type Browser, type ExtensionStatus } from "./browserExtension";
import UiIcon from "./UiIcon.vue";
import { useActivationGuard } from "./useActivationGuard";

const props = defineProps<{ disabled: boolean }>();
const expanded = ref(false);
const status = shallowRef<ExtensionStatus>();
const selected = ref<Browser>("chrome");
const current = computed(() => status.value?.browsers.find(item => item.browser === selected.value));
const mismatch = computed(() => !!current.value?.connectedVersion && current.value.connectedVersion !== status.value?.version);
const fileMismatch = computed(() => current.value?.prepared && !current.value.recoveryFailed
  && current.value.preparedVersion !== undefined && current.value.preparedVersion !== status.value?.version);
const newer = computed(() => {
  const bundled = status.value?.version;
  return !!bundled && [current.value?.connectedVersion, current.value?.preparedVersion]
    .some(value => newerThan(value, bundled));
});
const updating = computed(() => !!(fileMismatch.value || mismatch.value));
const awaiting = ref<Browser>();
const prepareLabel = computed(() => updating.value || awaiting.value === selected.value ? "准备更新" : current.value?.prepared ? "重新准备" : "去安装");
const managerAddress = computed(() => selected.value === "qq" ? "" : selected.value + "://extensions/");
const copying = ref(false);
const copyMessage = ref("");
const busy = ref(false);
const confirmDisconnect = ref(false);
const { locked, guard } = useActivationGuard();
const step = ref<HTMLElement>();
const feedback = ref<HTMLElement>();
const issue = ref("");
const notice = ref("");
let generation = 0;
let timer: number | undefined;

function stop() {
  window.clearTimeout(timer);
  generation++;
}

function select(browser: Browser) {
  selected.value = browser;
  confirmDisconnect.value = false;
  issue.value = notice.value = copyMessage.value = "";
}

async function refresh(initial = false) {
  stop();
  const request = generation;
  try {
    const next = await readExtensionStatus();
    if (request !== generation) return;
    status.value = next;
    if (awaiting.value === selected.value && current.value?.connectedVersion === next.version
      && !current.value.profileMismatch && current.value.preparedVersion === next.version) {
      awaiting.value = undefined;
      notice.value = "已确认 " + browserLabels[selected.value] + " 扩展更新至 " + next.version + "。";
    }
    if (initial) {
      const installed = (Object.keys(browserLabels) as Browser[]).find(key =>
        next.browsers.some(item => item.browser === key && item.installed));
      select(installed ?? next.browsers.find(item => item.prepared)?.browser ?? "chrome");
    }
    if (next.browsers.some(item => item.prepared)) timer = window.setTimeout(refresh, 5000);
  } catch (error) {
    if (request !== generation) return;
    status.value = undefined;
    issue.value = typeof error === "string" ? error : "无法核对浏览器扩展状态，请重新检测。";
  }
}
onBeforeUnmount(stop);

function toggle() {
  if (props.disabled || busy.value) return;
  expanded.value = !expanded.value;
  stop();
  status.value = undefined;
  issue.value = notice.value = "";
  if (expanded.value) void refresh(true);
}

async function copyAddress() {
  const address = managerAddress.value;
  if (props.disabled || busy.value || copying.value || !address) return;
  copying.value = true;
  try {
    await navigator.clipboard.writeText(address);
    if (address === managerAddress.value) copyMessage.value = "已复制，请粘贴到浏览器地址栏。";
  } catch {
    if (address === managerAddress.value) copyMessage.value = "复制失败，请选中上方地址手动复制。";
  } finally {
    copying.value = false;
  }
}

async function openTarget(browser: Browser, target: "manager" | "files") {
  try {
    await invoke("browser_extension_open", { browser, target });
  } catch (error) {
    const fallback = target === "manager" ? "请手动打开浏览器。" : "请按路径打开扩展目录。";
    issue.value = [issue.value, typeof error === "string" ? error : fallback].filter(Boolean).join(" ");
  }
}

async function perform(action: "prepare" | "manager" | "files" | "disconnect", event: MouseEvent) {
  if (props.disabled || busy.value || !current.value || event.detail > 1) return;
  if (action === "disconnect" && (!confirmDisconnect.value || locked.value || !current.value.prepared)) return;
  const update = action === "prepare" && (updating.value || awaiting.value === selected.value);
  if (action === "prepare" && (newer.value || current.value.updatingBlocked)) return;
  stop(); // A pending poll must not overwrite a newer preparation or disconnect.
  const request = generation;
  const browser = selected.value;
  busy.value = true;
  issue.value = notice.value = "";
  confirmDisconnect.value = false;
  try {
    if (action === "prepare") {
      const detected = current.value.installed;
      await prepareExtension(browser);
      copyMessage.value = "";
      if (request === generation && update) {
        awaiting.value = browser;
      } else if (request === generation) {
        if (detected) await openTarget(browser, "manager");
        if (request === generation) await openTarget(browser, "files");
      }
    } else if (action === "disconnect") {
      await invoke("browser_extension_disconnect", { browser });
      if (awaiting.value === browser) awaiting.value = undefined;
      notice.value = "本机连接已断开。请在浏览器中停用或移除扩展以停止连接检测。重连请重新准备文件并重新加载或安装。";
    } else {
      await openTarget(browser, action);
    }
  } catch (error) {
    issue.value = typeof error === "string" ? error : "操作结果未知，请核对扩展状态。";
  } finally {
    if (request === generation) {
      await refresh();
      await nextTick();
      if (feedback.value) feedback.value.scrollIntoView({block:"nearest"});
      else if (action === "prepare") step.value?.scrollIntoView({block:"nearest"});
    }
    busy.value = false;
  }
}
</script>

<template>
  <section class="extension">
    <button class="heading" type="button" :disabled="disabled || busy" :aria-expanded="expanded" @click="toggle">
      <UiIcon name="window" :size="16"/><strong>浏览器扩展</strong>
      <UiIcon :name="expanded ? 'chevron-down' : 'chevron-right'" :size="15"/>
    </button>
    <template v-if="expanded">
      <div v-if="issue" ref="feedback" role="alert" class="panel-error">{{ issue }}</div>
      <p v-else-if="notice" ref="feedback" role="status">{{ notice }}</p>
      <template v-if="current && status">
        <div class="segments" role="group" aria-label="扩展目标浏览器">
          <button v-for="(label, key) in browserLabels" :key="key" type="button" :aria-pressed="selected===key"
            :disabled="disabled || busy" @click="select(key)">{{ label }}</button>
        </div>
        <div class="state" role="status">
          <span>{{ current.installed ? '已检测到 ' + browserLabels[selected] : '未在常用位置找到，可手动导入' }}</span>
          <strong v-if="current.recoveryFailed" class="warning">恢复失败</strong>
          <strong v-else-if="current.connectedVersion" :class="{ warning: mismatch }">最近在线 · {{ current.connectedVersion }}</strong>
          <strong v-else>{{ current.prepared ? "等待连接" : "本机未配对" }}</strong>
        </div>
        <p v-if="current.recoveryFailed" class="warning" role="alert">未能恢复本机连接。请重新准备并加载扩展，或断开连接。</p>
        <p v-else-if="newer" class="warning">现有扩展比内置版本 {{ status.version }} 新，请先更新待办清单。</p>
        <p v-else-if="fileMismatch" class="warning">内置版本 {{ status.version }} · 本机文件 {{ current.preparedVersion || '版本未知' }}。请先准备更新。</p>
        <p v-else-if="mismatch || awaiting===selected" role="status" class="warning">内置版本 {{ status.version }}。{{ current.preparedVersion===status.version ? '更新文件已准备，等待浏览器回报新版本。' : '请先准备更新。' }}已解压的扩展请在管理页点「重新加载」，导入安装的请重新导入新版文件。</p>
        <p v-if="current.updatingBlocked">Chrome 任务尚未结束，完成或取消后可更新。</p>
        <template v-if="!current.recoveryFailed && (!current.connectedVersion || updating || awaiting===selected)">
          <p v-if="selected==='qq'" ref="step">从菜单进入「扩展程序」或「插件中心 → 管理扩展程序」，将 TodoList.crx 拖入应用中心并确认。也可开启开发者模式，加载已解压的扩展。</p>
          <div v-else ref="step" class="actions">
            <code>{{ managerAddress }}</code>
            <button type="button" :disabled="disabled || busy || copying" @click="copyAddress">复制管理地址</button>
            <p v-if="copyMessage" role="status">{{ copyMessage }}</p>
            <p v-if="selected==='chrome'">打开上方地址，开启「开发者模式」，拖入 TodoList.zip。若无法导入，点「加载已解压的扩展程序」，选择旁边的 TodoList 文件夹。</p>
            <p v-else>打开上方地址，开启「开发者模式」，点「加载解压缩的扩展」，选择 TodoList 文件夹。</p>
          </div>
          <template v-if="current.prepared">
            <code class="path">{{ current.installPath }}</code>
            <div class="actions">
              <button type="button" :disabled="disabled || busy" @click="perform('files', $event)">{{ selected==='edge' ? '打开目录' : '定位安装包' }}</button>
              <button v-if="current.installed" type="button" :disabled="disabled || busy" @click="perform('manager', $event)">打开浏览器</button>
            </div>
            <p>请保留扩展目录。安装后自动检测连接。</p>
          </template>
        </template>
        <p v-if="current.connectedVersion">最近在线只表示该安装包有响应，无法确认网页登录或授权。</p>
        <p v-if="current.profileMismatch" class="warning" role="alert">已忽略另一个 Chrome 用户配置的连接。需要更换或重装时，请先断开，再重新准备并加载扩展。</p>
        <template v-if="selected==='chrome'">
          <p>在已登录的 Chrome 用户配置中安装扩展。输入 /浏览器 即可编排后台网页操作。</p>
          <p>首次访问时，在扩展中选择「仅本次」「始终读取」「读取及操作」或「禁止」，按提示授权。也可在扩展的「管理站点权限」中直接输入网站地址，核对后新增、调整或撤销。</p>
        </template>
        <p v-else>当前仅支持手动预填。后台网页操作请使用 Chrome。</p>
        <p>文件含本机连接信息，请勿分享。</p>
        <template v-if="confirmDisconnect">
          <p>断开 {{ browserLabels[selected] }} 的本机连接？要停止连接检测，还需在浏览器中停用或移除扩展。</p>
          <div class="actions">
            <button type="button" :disabled="disabled || busy" @click="confirmDisconnect=false">取消</button>
            <button type="button" class="danger" :disabled="disabled || busy || locked || !current.prepared" @click="perform('disconnect', $event)">确认断开</button>
          </div>
        </template>
        <div v-else class="actions">
          <p v-if="updating || awaiting===selected" id="install-note">更新仅替换本机文件，保留配对，不会自动打开浏览器。请在浏览器中重新加载或导入。</p>
          <p v-else id="install-note">点击「{{ prepareLabel }}」将打开{{ current.installed ? "浏览器和" : "" }}本地文件夹。</p>
          <button type="button" :class="{primary: !current.prepared || updating || current.recoveryFailed}" :disabled="disabled || busy || newer || current.updatingBlocked"
            aria-describedby="install-note" @click="perform('prepare', $event)">{{ prepareLabel }}</button>
          <button v-if="current.prepared" type="button" :disabled="disabled || busy" @click="confirmDisconnect=true; guard()">断开连接</button>
        </div>
      </template>
      <button v-else-if="issue" type="button" :disabled="disabled || busy" @click="issue=''; refresh(true)">重新检测</button>
      <p v-else role="status">正在检测浏览器…</p>
    </template>
  </section>
</template>

<style scoped>
.heading, .state, .actions { display: flex; align-items: center; gap: 6px; }
.heading { padding: 5px 0; background: transparent; border: 0; color: var(--brand-ink); }
.heading strong { flex: 1; text-align: left; color: var(--text); }
.segments button { font-size: 12px; }
.state, .actions { flex-wrap: wrap; font-size: 12px; }
.actions p { width: 100%; }
.state { justify-content: space-between; color: var(--muted); }
.state strong, code { color: var(--brand-ink); }
code { user-select: all; cursor: text; }
.path { overflow-wrap: anywhere; padding: 6px; background: var(--subtle); border-radius: var(--radius-field); font-size: 12px; }
.extension .warning { color: var(--warning); }
.danger { color: var(--danger); }
</style>
