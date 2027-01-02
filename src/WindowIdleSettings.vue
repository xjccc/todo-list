<script setup lang="ts">
import { ref } from "vue";
import type { DisplayPreferences } from "./preferences";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const delayOptions = [500, 1000, 2000, 5000].map(value => ({ value, label: value / 1000 + " 秒" }));
const opacityOptions = [100, 85, 70, 55, 40].map(value => ({ value, label: value + "%" }));
const display = defineModel<DisplayPreferences>({ required: true });
const dialog = ref<HTMLDialogElement>();
const draft = ref({ ...display.value });
function open() {
  draft.value = { ...display.value };
  dialog.value?.showModal();
}
function apply() {
  display.value = { ...draft.value };
  dialog.value?.close();
}
</script>
<template>
  <button type="button" class="idle-options" aria-label="智能收起" @click="open">
    智能收起 · {{ display.autoHide ? display.hideDelay / 1000 + ' 秒' : '关' }}<UiIcon name="chevron-right" :size="13" />
  </button>
  <dialog ref="dialog" aria-labelledby="idle-title">
    <form @submit.prevent="apply">
      <h3 id="idle-title">智能收起</h3>
      <p class="muted">鼠标离开后，清单可缩到最近的屏幕边缘，保留待办数量。编辑和设置时保持展开。</p>
      <label>离开后收起到屏幕边缘<input v-model="draft.autoHide" class="switch" type="checkbox"></label>
      <div class="select-row">
        <span>离开多久后生效</span>
        <UiSelect v-model="draft.hideDelay" label="离开多久后生效" :options="delayOptions" />
      </div>
      <label>悬停展开<input v-model="draft.hoverExpand" :disabled="!draft.autoHide" class="switch" type="checkbox"></label>
      <div class="select-row">
        <span>闲置时内容不透明度</span>
        <UiSelect v-model="draft.idleOpacity" label="闲置时内容不透明度" :options="opacityOptions" />
      </div>
      <p class="muted">点击标签随时展开。返回后请保存窗口设置。</p>
      <div class="actions"><button type="button" @click="dialog?.close()">取消</button><button class="primary" type="submit">确定</button></div>
    </form>
  </dialog>
</template>
<style scoped>
.idle-options { display: inline-flex; align-items: center; gap: 2px; padding: 2px 4px 2px 2px; min-height: 26px; font-size: 12px; color: var(--brand-ink); background: transparent; border: 0; }
dialog { width: min(328px, 92%); padding: 16px; border-radius: var(--radius-panel); color: var(--text); background: var(--surface); box-shadow: var(--shadow); border: 1px solid var(--outline); }
form { display: grid; gap: 8px; font-size: 13px; }
h3, p { margin: 0; }
h3 { font-size: 16px; }
label, .select-row, .actions { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-height: 32px; }
.select-row > button { width: 92px; }
.actions button { min-height: 34px; flex: 1; }
</style>
