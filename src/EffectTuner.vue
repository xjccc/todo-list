<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { defaultTuning, parseEffect, type ScreenEffect } from "./reminderEffect";
import ReminderEffect from "./ReminderEffect.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{ effect: ScreenEffect }>();
const emit = defineEmits<{ apply: [effect: ScreenEffect]; close: [] }>();
const dialog = ref<HTMLDialogElement>();
const values = ref({ ...(props.effect.tuning ?? defaultTuning) });
const duration = ref(props.effect.duration);
const fields = [
  { key: "density", label: "粒子密度", min: 25, max: 150 },
  { key: "size", label: "粒子大小", min: 50, max: 150 },
  { key: "glow", label: "泛光强度", min: 0, max: 150 },
  { key: "dim", label: "背景暗度", min: 0, max: 70 },
] as const;
const colors = [["原色", ""], ["冰蓝", "#64dfff"], ["薄荷", "#67f5be"], ["鎏金", "#ffb83e"], ["玫瑰", "#ff759f"], ["紫罗兰", "#b58aff"]];
const result = computed(() => {
  const original = props.effect;
  const edited = { ...original, duration: duration.value, tuning: { ...values.value } };
  if (edited.effect === "scene" && original.duration !== duration.value) {
    // Always retime the original to avoid accumulating drift across slider events.
    const ratio = duration.value / original.duration;
    edited.layers = edited.layers.map(layer => {
      const delay = Math.min(duration.value - .5, layer.delay * ratio);
      if (layer.life === undefined) return { ...layer, delay };
      return { ...layer, delay, life: Math.max(.5, Math.min(layer.life * ratio, duration.value - delay)) };
    });
  }
  try {
    const spec = parseEffect(edited);
    if (!("html" in spec)) return { spec, error: "" };
  } catch (error) {
    return { spec: original, error: error instanceof Error ? error.message : "请检查动效参数" };
  }
  return { spec: original, error: "不支持的动效" };
});
const changed = computed(() => duration.value !== props.effect.duration
  || JSON.stringify(values.value) !== JSON.stringify(props.effect.tuning ?? defaultTuning));
function reset() {
  values.value = { ...defaultTuning };
  duration.value = props.effect.duration;
}
function apply() {
  if (result.value.error || !changed.value) return;
  dialog.value?.close();
  emit("apply", result.value.spec);
}
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog ref="dialog" aria-label="动效微调" @close="emit('close')">
    <form @submit.prevent="apply">
      <header><strong>动效微调</strong><button type="button" @click="reset">重置参数</button></header>
      <div class="preview" :style="{ '--darkness': values.dim / 100 }">
        <ReminderEffect :effect="result.spec" editing />
      </div>
      <div class="tuner-fields">
        <div class="words">
          <input aria-label="粒子文字" v-model="values.text" maxlength="24" placeholder="粒子文字（选填）" autocomplete="off">
          <button type="button" @click="values.text = values.text ? '' : '休息一下'">{{ values.text ? '清空' : '试一试' }}</button>
        </div>
        <p v-if="result.error" role="alert" class="panel-error">{{ result.error }}</p>
        <p v-else class="note">最多 12 个字符，仅在本机绘制。</p>
        <div class="palette" role="group" aria-label="动效配色">
          <button v-for="[name, color] in colors" :key="name" type="button" :aria-label="name" :title="name"
            :aria-pressed="color === values.color" :style="{ backgroundColor: color }" @click="values.color = color">
            <UiIcon v-if="color === values.color" name="check" :size="14" />
          </button>
          <input :value="values.color || '#79dfff'" @input="values.color = ($event.target as HTMLInputElement).value" type="color" aria-label="自选颜色" title="自选颜色">
        </div>
        <label v-for="field in fields" :key="field.key" class="slider">
          {{ field.label }}<input type="range" :aria-label="field.label" v-model.number="values[field.key]" :min="field.min" :max="field.max" step="1">
          <span>{{ values[field.key] }}%</span>
        </label>
        <label class="slider">播放时长<input aria-label="播放时长" v-model.number="duration" type="range" min="1" max="5" step="0.1"><span>{{ duration }} 秒</span></label>
      </div>
      <footer><button type="button" @click="dialog?.close()">取消</button>
        <button type="submit" class="primary" :disabled="!changed || !!result.error">应用到预览</button></footer>
    </form>
  </dialog>
</template>

<style scoped>
dialog { width: min(368px, calc(100% - 20px)); background: var(--surface); color: var(--text); border: 1px solid var(--outline); border-radius: 18px; padding: 0; box-shadow: var(--shadow); }
dialog::backdrop { background: rgb(5 9 18 / .44); backdrop-filter: blur(4px); }
form { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto minmax(0,1fr) auto; gap: 8px; max-height: calc(100vh - 34px); padding: 13px; }
header, footer, .palette, .words { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
header strong { font-size: 16px; }
header button, .words button { background: none; border: 0; padding: 3px; color: var(--focus); flex: none; }
.preview { height: clamp(74px, 19vh, 135px); border-radius: 13px; position: relative; overflow: hidden; background: radial-gradient(ellipse, #334563, #172038); isolation: isolate; }
.preview::before { content: ''; position: absolute; inset: 0; background: rgb(0 0 0 / var(--darkness)); }
.preview :deep(.reminder-effect) { position: relative; }
.tuner-fields { overflow: auto; scrollbar-width: thin; margin: -3px; padding: 3px 7px; }
.words input { flex: 1; }
.note { color: var(--muted); font-size: 12px; padding-top: 3px; }
.palette { padding: 8px 3px; }
.palette button, .palette input { width: 24px; height: 24px; border-radius: 50%; padding: 0; border: 1px solid var(--line); color: #14223a; display: grid; place-items: center; }
.palette input { border-radius: 6px; cursor: pointer; }
.palette button:first-child { background: conic-gradient(#83e7ff,#af9aff,#ff98a6,#ffd073,#83e7ff); }
.palette button[aria-pressed=true] { box-shadow: 0 0 0 2px var(--surface), 0 0 0 3px var(--focus); }
.slider { display: grid; grid-template-columns: 56px minmax(0, 1fr) 45px; gap: 7px; align-items: center; min-height: 27px; }
.slider input { accent-color: #3486ee; padding: 0; margin: 0; cursor: pointer; }
.slider span { font-variant-numeric: tabular-nums; text-align: right; color: var(--muted); }
footer { padding-top: 9px; border-top: 1px solid var(--line); }
footer button { flex: 1; min-height: 35px; }
footer button.primary { flex: 2; }
@media (max-height: 400px) { form { gap: 7px; padding: 10px; } }
</style>
