<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { automation, isDesktop, type Step } from "./automation";

const step = defineModel<Step>({ required: true });
const props = defineProps<{ permissionRevision: number }>();
type Field = "app" | "target";
const picker = ref<Field>();
const items = ref<string[]>([]);
const loading = ref(false);
const message = ref("");
const filter = ref("");
const choices = computed(() => items.value.filter(item => item.toLowerCase().includes(filter.value.toLowerCase())));
let request = 0;

function close() {
  request++;
  picker.value = undefined;
  loading.value = false;
  message.value = filter.value = "";
  items.value = [];
}
// Moving steps can reuse this editor for a different target.
watch([step, () => step.value.app, () => step.value.target, () => props.permissionRevision], close, { flush: "sync" });
onBeforeUnmount(close);

async function show(field: Field) {
  const { app, kind } = step.value;
  if (picker.value === field) return close();
  if (!isDesktop(kind)) return;
  close();
  const current = request;
  picker.value = field;
  loading.value = true;
  try {
    if (field === "app") {
      const info = await automation.desktopInfo();
      if (current !== request) return;
      message.value = info.detail;
      if (info.available) items.value = info.apps;
    } else {
      const targets = await automation.desktopTargets(app, kind);
      if (current !== request) return;
      items.value = targets;
      message.value = targets.length ? "仅显示可唯一定位的控件，最多 100 个。" : "未找到可唯一定位的控件，请检查应用窗口。";
    }
  } catch (reason) {
    if (current === request) message.value = String(reason);
  } finally {
    if (current === request) loading.value = false;
  }
}
function choose(item: string) {
  if (picker.value === "app") {
    if (step.value.app !== item) step.value.target = "";
    step.value.app = item;
  } else if (picker.value === "target") step.value.target = item;
  close();
}
</script>

<template>
  <div class="desktop-field">
    <label>应用名称<input required v-model.trim="step.app" maxlength="128" placeholder="已打开的应用" @input="step.target=''"></label>
    <button type="button" :aria-expanded="picker==='app'" @click="show('app')">{{ picker==="app" ? "收起" : "选应用" }}</button>
  </div>
  <div class="desktop-field">
    <label>控件名称<input required v-model.trim="step.target" maxlength="160" placeholder="与界面名称完全一致"></label>
    <button type="button" :aria-expanded="picker==='target'" :disabled="!step.app" @click="show('target')">{{ picker==="target" ? "收起" : "选控件" }}</button>
  </div>
  <p>仅在本机读取应用和控件名称，不会发送给 AI。</p>
  <div class="options" v-if="picker">
    <p role="status">{{ loading ? "正在读取…" : message }}</p>
    <input v-if="items.length>8" aria-label="筛选名称" v-model="filter" maxlength="160" placeholder="筛选" @keydown.enter.prevent>
    <p v-if="items.length && !choices.length">没有匹配项</p>
    <div v-if="choices.length" class="choices">
      <button v-for="item in choices" :key="item" type="button" @click="choose(item)">{{ item }}</button>
    </div>
  </div>
</template>

<style scoped>
.desktop-field { display: flex; align-items: end; gap: 6px; }
.desktop-field label { flex: 1; }
.desktop-field button { min-height: 34px; color: var(--brand-ink); }
.options, .choices { display: grid; gap: 5px; grid-template-columns: minmax(0,1fr); }
.choices { max-height: 154px; overflow: auto; }
.choices button { text-align: left; overflow-wrap: anywhere; }
</style>
