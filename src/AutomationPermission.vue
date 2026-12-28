<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { automation, type DesktopPermission } from "./automation";
import UiIcon from "./UiIcon.vue";

defineProps<{ failedRun?: boolean }>();
const emit = defineEmits<{ recheck: [] }>();
const labels = {
  granted: "已授权", denied: "未授权", unknown: "待确认",
  unavailable: "暂不可用", notRequired: "无需授权",
};
const permission = shallowRef<DesktopPermission>();
const state = computed(() => permission.value?.state);
const needsGrant = computed(() => state.value === "denied" || state.value === "unknown");
const busy = ref<"checking" | "opening">();
const notice = ref("");
let closed = false;
let checkOnReturn = false;

// System Settings can return focus before the launch command has resolved.
function finish() {
  busy.value = undefined;
  if (!closed && checkOnReturn) {
    checkOnReturn = false;
    void check();
  }
}
async function check() {
  if (busy.value || closed) return;
  busy.value = "checking";
  notice.value = "";
  if (permission.value) emit("recheck");
  try {
    const result = await automation.desktopPermission();
    if (!closed && !checkOnReturn) permission.value = result;
  } catch {
    if (!closed && !checkOnReturn)
      permission.value = { state: "unavailable", detail: "权限检测失败，请稍后重试。" };
  } finally { finish(); }
}
async function openSettings(event: MouseEvent) {
  if (busy.value || event.detail > 1 || !(needsGrant.value || state.value === "granted")) return;
  busy.value = "opening";
  notice.value = "";
  try {
    await automation.requestDesktopPermission();
    notice.value = "请在系统设置中授权，返回后将自动检测。";
  } catch {
    notice.value = "无法打开系统设置，请在系统隐私设置中手动授权。";
  } finally { finish(); }
}
function onFocus() {
  if (state.value === "notRequired") return;
  if (busy.value) checkOnReturn = true;
  else void check();
}
onMounted(() => {
  window.addEventListener("focus", onFocus);
  void check();
});
onBeforeUnmount(() => {
  closed = true;
  window.removeEventListener("focus", onFocus);
});
</script>

<template>
  <div class="permission" role="group" aria-label="桌面操作权限">
    <div class="permission-state">
      <strong><UiIcon :name="state==='granted' ? 'shield-check' : 'shield'" :size="15"/>桌面权限</strong>
      <span role="status" :class="{ warning: needsGrant || state==='unavailable' }">
        {{ busy==='checking' || !state ? "检测中…" : labels[state] }}
      </span>
    </div>
    <div class="permission-actions">
      <button type="button" :disabled="!!busy" @click="check"><UiIcon name="refresh" :size="13"/>重新检测</button>
      <button type="button" v-if="needsGrant || state==='granted'" :class="{ primary: needsGrant }"
        :disabled="!!busy" @click="openSettings">
        {{ busy==='opening' ? "正在打开…" : needsGrant ? "立即授权" : "权限设置" }}
      </button>
    </div>
    <p v-if="permission?.detail">{{ permission.detail }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="failedRun && state==='granted'">不会自动重试。请核对已执行的步骤后，再到「操作」手动执行。</p>
  </div>
</template>

<style scoped>
.permission { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 9px 10px; border-radius: 12px; background: var(--subtle); }
.permission-state, .permission-actions, strong, button { display: flex; align-items: center; gap: 6px; }
.permission-state { gap: 10px; }
.permission-actions { flex: 1; }
.permission p { flex-basis: 100%; }
strong svg, span, button:not(.primary) { color: var(--brand-ink); }
span, button { font-size: 12px; }
.warning { color: var(--warning); }
.permission-actions button { flex: 1; min-width: 82px; justify-content: center; min-height: 30px; padding: 5px; }
button:not(.primary) { background: var(--soft); }
</style>
