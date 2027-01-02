<script setup lang="ts">
import { computed, ref } from "vue";
import { selectedKey, browserNames, chooseBrowser, useYunxiaoBrowser, type YunxiaoBrowser } from "./yunxiaoBrowser";

defineProps<{ disabled: boolean; compact?: boolean }>();
const selection = useYunxiaoBrowser();
const browser = computed(() => selectedKey(selection.value));
const picker = ref<HTMLDialogElement>();
const failed = ref(false);
function choose(key: YunxiaoBrowser) {
  failed.value = !chooseBrowser(key);
  picker.value?.close();
}
</script>

<template>
  <button type="button" class="browser" aria-haspopup="dialog" :disabled="disabled" @click="picker?.showModal()">
    <span class="sr-only">云效浏览器</span>{{ browser ? compact ? browserNames[browser].replace(/^(Google|Microsoft) /, '') : browserNames[browser] : '请选择浏览器' }}<span aria-hidden="true">⌄</span>
  </button>
  <dialog ref="picker" aria-label="选择云效浏览器" @keydown.esc.stop>
    <div class="picker-heading"><strong>云效浏览器</strong><button type="button" @click="picker?.close()">取消</button></div>
    <button v-for="(name, key) in browserNames" :key="key" type="button" :disabled="disabled"
      :aria-pressed="key===browser" @click="choose(key)">{{ name }}</button>
  </dialog>
  <span v-if="failed || !browser" class="browser-error" role="alert">{{ failed ? '未能保存，浏览器未切换。' : '无法确认云效浏览器，请重新选择。' }}</span>
</template>

<style scoped>
.browser,.picker-heading,dialog > button { display:flex; align-items:center; justify-content:space-between; gap:6px; }
.browser { color:var(--text); background:var(--field); border:1px solid var(--outline); padding:5px 8px; min-height:28px; }
dialog { width:240px; padding:10px; border-radius:var(--radius-panel); border:1px solid var(--outline); background:var(--surface); color:var(--text); box-shadow:var(--shadow); font-size:13px; }
.picker-heading { padding:0 6px 5px; }
.picker-heading button { color:var(--brand-ink); padding:5px; border:0; background:transparent; }
dialog > button { width:100%; padding:7px 9px; min-height:32px; margin-top:2px; border:0; background:transparent; }
dialog > button[aria-pressed=true] { background:var(--selection-bg); color:var(--selection-fg); }
dialog > button[aria-pressed=true]::after { content:'✓'; }
.browser-error { grid-column:1/-1; color:var(--danger); }
</style>
