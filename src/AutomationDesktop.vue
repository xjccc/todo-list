<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { automation, isDesktop, type DesktopChoice, type Step } from "./automation";
import { desktopStep } from "./desktopSteps";
import AutomationChoices from "./AutomationChoices.vue";

const step = defineModel<Step>({ required: true });
const props = defineProps<{ permissionRevision: number }>();
const target = computed(() => desktopStep(step.value.kind)?.target);
type Field = "app" | "target";
const picker = ref<Field>();
const items = ref<DesktopChoice[]>([]);
const loading = ref(false);
const message = ref("");
const choice = (name: string) => ({ name, identifier: name });
let request = 0;

function close() {
  request++;
  picker.value = undefined;
  loading.value = false;
  message.value = "";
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
      if (info.available) items.value = info.choices ?? info.apps.map(choice);
    } else {
      const targets = await automation.desktopTargets(app, kind);
      if (current !== request) return;
      items.value = targets.map(choice);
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
  <div v-if="target!=='system'" class="desktop-field">
    <label>应用名称<input required v-model.trim="step.app" maxlength="128" @input="step.target=''"
      :placeholder="step.kind==='appLaunch' ? '应用名称或标识' : target==='application' || target==='notification' ? '通知中心显示的应用名' : '已打开的应用'"></label>
    <button v-if="target==='control' || target==='window'" type="button" :aria-expanded="picker==='app'" @click="show('app')">{{ picker==="app" ? "收起" : "选应用" }}</button>
  </div>
  <div v-if="target==='control'" class="desktop-field">
    <label>{{ step.kind==='appDrag' ? "起点控件" : "控件名称" }}<input required v-model.trim="step.target" maxlength="160" placeholder="与界面名称完全一致"></label>
    <button type="button" :aria-expanded="picker==='target'" :disabled="!step.app" @click="show('target')">{{ picker==="target" ? "收起" : "选控件" }}</button>
  </div>
  <p v-if="target==='control'">可用控件名称或唯一的 #标识。列表仅在本机读取，不会发送给 AI。</p>
  <label v-if="target==='notification'">通知标题
    <input required v-model.trim="step.target" maxlength="160" placeholder="与通知标题完全一致">
  </label>
  <div class="options" v-if="picker">
    <p role="status">{{ loading ? "正在读取…" : message }}</p>
    <AutomationChoices :key="picker" :items="items" @choose="choose"/>
  </div>
</template>

<style scoped>
.desktop-field { display: flex; align-items: end; gap: 6px; }
.desktop-field label { flex: 1; }
.desktop-field button { min-height: 34px; color: var(--brand-ink); }
.options { display: grid; gap: 5px; grid-template-columns: minmax(0,1fr); }
</style>
