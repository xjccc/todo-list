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
    <div class="heading"><strong>云效浏览器</strong><button type="button" @click="picker?.close()">取消</button></div>
    <button v-for="(name, key) in browserNames" :key="key" type="button" :disabled="disabled"
      :aria-pressed="key===browser" @click="choose(key)">{{ name }}</button>
  </dialog>
  <span v-if="failed || !browser" class="browser-error" role="alert">{{ failed ? '未能保存，浏览器未切换。' : '无法确认云效浏览器，请重新选择。' }}</span>
</template>

<style scoped>
.browser,.heading,dialog > button { display:flex; align-items:center; justify-content:space-between; gap:6px; }
.browser { color:var(--brand-ink); background:var(--soft); padding:5px 8px; min-height:28px; }
dialog { width:240px; padding:10px; border-radius:15px; border:1px solid var(--outline); background:var(--surface); color:var(--text); box-shadow:var(--shadow); }
dialog::backdrop { background:#11182255; }
.heading { padding:0 6px 5px; }
.heading button { color:var(--brand-ink); padding:5px; }
dialog > button { width:100%; padding:7px 9px; min-height:32px; margin-top:2px; }
dialog > button[aria-pressed=true] { background:var(--brand-soft); color:var(--brand-ink); }
dialog > button[aria-pressed=true]::after { content:'✓'; }
.browser-error { grid-column:1/-1; color:var(--danger); }
</style>
