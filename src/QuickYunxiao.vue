<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { localDay } from "./tasks";
import { useActivationGuard } from "./useActivationGuard";
import { previewBug, type BugPreview } from "./yunxiao";

const props = defineProps<{ url: string; day: string; disabled: boolean }>();
const emit = defineEmits<{ read: []; plain: []; connect: []; start: [url: string, token: string, day: string] }>();
const preview = shallowRef<BugPreview>();
const reading = ref(false);
const error = ref("");
const needsConnection = computed(() => error.value === "YUNXIAO_NOT_CONFIGURED");
const { locked, guard } = useActivationGuard();
let generation = 0;

function discard() {
  generation++;
  reading.value = false;
  preview.value = undefined;
  error.value = "";
}
function visible() {
  return document.visibilityState !== "hidden" && document.hasFocus();
}
function visibilityChanged() {
  if (!visible()) discard();
}
async function read() {
  // Enter in the URL field can read but never authorize a write.
  if (props.disabled || locked.value || reading.value || preview.value || !visible()) return;
  emit("read");
  const current = ++generation;
  reading.value = true;
  error.value = "";
  try {
    const value = await previewBug(props.url);
    if (current === generation && visible()) preview.value = value;
  } catch (reason) {
    if (current === generation) error.value = typeof reason === "string" ? reason : "读取失败，请检查云效连接。";
  } finally {
    if (current === generation) {
      reading.value = false;
      guard();
    }
  }
}
function confirm(event: MouseEvent) {
  if (event.detail > 1 || locked.value || props.disabled || !preview.value || !visible()) return;
  if (props.day !== localDay()) {
    discard();
    error.value = "日期已变化，请重新读取。";
    return;
  }
  const { token } = preview.value;
  discard();
  guard();
  emit("start", props.url, token, props.day);
}
watch(() => props.day, discard);
onMounted(() => {
  window.addEventListener("blur", discard);
  document.addEventListener("visibilitychange", visibilityChanged);
});
onBeforeUnmount(() => {
  discard();
  window.removeEventListener("blur", discard);
  document.removeEventListener("visibilitychange", visibilityChanged);
});
defineExpose({ read, hasPreview: computed(() => !!preview.value), error });
</script>

<template>
  <section aria-label="云效缺陷" class="bug" @pointerdown.capture="locked && guard()">
    <template v-if="preview">
      <h3><span>{{ preview.number }}</span> {{ preview.title }}</h3>
      <p>加入后从「{{ preview.status }}」改为「{{ preview.startStatus }}」，勾选完成后改为「{{ preview.doneStatus }}」。</p>
      <div class="dates">
        <p>计划开始时间　{{ preview.plannedStart || "未设置" }} → 今天（{{ day }}）</p>
        <p>计划完成时间　{{ preview.plannedFinish || "未设置" }} → 勾选完成日</p>
        <p v-if="preview.plannedStart || preview.plannedFinish" class="overwrite">已有计划日期会在对应步骤被覆盖。</p>
      </div>
      <p>从加入到勾选完成计算工时，包含夜间，按分钟向上取整，登记在完成日。</p>
    </template>
    <template v-else-if="needsConnection">
      <p class="read-error" role="alert">云效尚未连接。请填写组织 ID 和个人访问令牌。<br><small>{{ error }}</small></p>
      <p>浏览器登录无法替代云效连接。链接将保留，保存连接后请重新唤起快速录入并读取。</p>
    </template>
    <p v-else-if="error" class="read-error" role="alert">{{ error }}</p>
    <p v-else role="status">{{ reading ? "正在读取云效缺陷…" : "回车读取云效缺陷，确认后才会更新云效。" }}</p>
    <div class="choices">
      <button type="button" :disabled="disabled || reading || locked" @click="emit('plain')">仅添加普通待办</button>
      <button v-if="preview" type="button" class="primary" :disabled="disabled || locked" @click="confirm">加入并授权本次联动</button>
      <button v-else-if="needsConnection" type="button" class="primary" :disabled="disabled || locked" @click="emit('connect')">去配置云效连接</button>
      <button v-else type="button" class="primary" :disabled="disabled || reading || locked" @click="read">读取云效缺陷</button>
    </div>
  </section>
</template>

<style scoped>
.bug { display:grid; flex:none; gap:8px; padding:12px; font-size:13px; border-radius:14px; background:var(--field); overflow-wrap:anywhere; }
.bug h3, .bug p { margin:0; line-height:1.5; }
.bug h3 { font-size:15px; }
.bug h3 span { color:var(--brand-ink); }
.bug p { color:var(--muted); }
.dates p { color:var(--text); }
.dates .overwrite { color:var(--warning); }
.bug .read-error { color:var(--danger); }
.choices { display:flex; justify-content:flex-end; gap:8px; }
.choices button { padding:7px; min-height:34px; }
.choices button:not(.primary) { background:var(--soft); }
@media(max-width:480px) {
  .bug { font-size:12px; padding:10px; }
  .choices button { flex:auto; padding-inline:4px; }
}
</style>
