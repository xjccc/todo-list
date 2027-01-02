<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useActivationGuard } from "./useActivationGuard";

const props = defineProps<{ id: number; disabled: boolean; queued: boolean }>();
const emit = defineEmits<{ refresh: [] }>();
const { guard, locked } = useActivationGuard();
const progress = ref("等待 Chrome 扩展响应…");
const stopping = ref(false);
const cancellationIssue = ref("");
let generation = 0;
let timer: number | undefined;
let disposed = false;

async function refresh() {
  if (disposed || stopping.value) return;
  const current = ++generation;
  if (!document.hidden) {
    try {
      const value = await invoke<unknown>("browser_task_status", { id: props.id });
      if (disposed || stopping.value || current !== generation) return;
      if (value !== null && (typeof value !== "string" || !value.trim() || value.length > 300))
        throw Error("无法识别执行进度");
      progress.value = value || (props.queued ? "已确认，等待 Chrome 执行。排队超过 2 分钟需重新确认。" : "正在核对执行状态…");
    } catch {
      if (!disposed && !stopping.value && current === generation) progress.value = "暂时无法获取进度，请稍后核对执行记录。";
    }
  }
  if (!disposed && !stopping.value && current === generation) timer = window.setTimeout(refresh, 1500);
}
async function cancel(event: MouseEvent) {
  if (props.disabled || disposed || locked.value || stopping.value || event.detail > 1) return;
  stopping.value = true;
  generation++;
  cancellationIssue.value = "";
  window.clearTimeout(timer);
  progress.value = "正在请求取消…";
  try {
    const cancelled = await invoke<unknown>("browser_task_cancel", { id: props.id });
    if (disposed) return;
    if (cancelled === true) {
      progress.value = "已请求取消。请核对网页中已发生的操作。";
      emit("refresh");
      return;
    }
    cancellationIssue.value = "任务状态已变化，请核对执行记录。";
  } catch {
    if (disposed) return;
    cancellationIssue.value = "无法确认是否取消。请核对进度或在 Chrome 扩展中查看。";
  }
  // Never repeat cancellation automatically. Re-read this exact step and
  // restore the control if it is still present.
  stopping.value = false;
  guard();
  emit("refresh");
  void refresh();
}
onMounted(() => { guard(); void refresh(); });
onBeforeUnmount(() => { disposed = true; window.clearTimeout(timer); });
</script>

<template>
  <div class="browser-progress">
    <strong role="status">{{ progress }}</strong>
    <p v-if="cancellationIssue" role="alert">{{ cancellationIssue }}</p>
    <p v-if="!queued">在 Chrome 扩展中授权、暂停或继续。切到任务页会暂停，切离后再继续。等待授权或暂停累计最多 10 分钟，另有 150 秒运行时间。</p>
    <button type="button" :disabled="disabled || locked || stopping" @click="cancel">取消浏览器任务</button>
  </div>
</template>

<style scoped>
.browser-progress { display: grid; justify-items: start; gap: 6px; }
.browser-progress strong { color: var(--brand-ink); overflow-wrap: anywhere; }
.browser-progress button { color: var(--danger); }
</style>
