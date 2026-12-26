<script setup lang="ts">
import { computed, ref } from "vue";
import { shortcutApi, shortcutKeys, type ShortcutStatus } from "./shortcut";
import UiIcon from "./UiIcon.vue";
import UiSelect from "./UiSelect.vue";

const keyOptions = [
  { value: "", label: "关闭快捷键" },
  ...shortcutKeys.map(value => ({ value, label: value, badge: value === "S" ? "默认" : undefined })),
];
const props = defineProps<{ status: ShortcutStatus | null; windows: boolean; blocked: boolean }>();
const emit = defineEmits<{ saved: [value: ShortcutStatus]; retry: []; busy: [value: boolean] }>();
const dialog = ref<HTMLDialogElement>();
const key = ref("S");
const global = ref(false);
const saving = ref(false);
const error = ref("");
const caption = computed(() => {
  if (!props.status) return "重新读取";
  const { config, active } = props.status;
  if (!config.key) return "已关闭";
  return (active ? "全局 " : "") + (props.windows ? "Ctrl+Alt+" : "⌘⌥") + config.key;
});

function edit() {
  if (!props.status) return emit("retry");
  key.value = props.status.config.key;
  global.value = props.status.config.enabled;
  error.value = props.status.warning ?? "";
  dialog.value?.showModal();
}
async function save() {
  if (saving.value || !dialog.value?.open) return;
  saving.value = true;
  emit("busy", true);
  try {
    const result = await shortcutApi.saveCycle(global.value && !!key.value, key.value);
    emit("saved", result);
    dialog.value.close();
  } catch (reason) {
    error.value = String(reason);
    // A failed rollback can leave the saved key without a native binding.
    try { emit("saved", await shortcutApi.readCycle()); }
    catch { error.value += " 无法核实当前绑定，请重新读取。"; emit("retry"); }
  } finally {
    saving.value = false;
    emit("busy", false);
  }
}
</script>
<template>
  <button class="cycle" type="button" aria-label="配置窗口循环快捷键" title="配置窗口循环快捷键" :disabled="blocked" @click="edit">
    <UiIcon name="keyboard" :size="15" />循环切换 <kbd>{{ caption }}</kbd>
  </button>
  <dialog ref="dialog" aria-labelledby="cycle-title" @cancel="saving && $event.preventDefault()">
    <form @submit.prevent="save">
      <h3 id="cycle-title">循环切换窗口</h3>
      <p class="muted">完整清单 → 悬浮窗 → 边角贴条 → 完整清单</p>
      <div class="combo">
        <span>{{ windows ? 'Ctrl + Alt' : '⌘ + Option' }} +</span>
        <UiSelect v-model="key" label="窗口循环按键" :options="keyOptions" :disabled="saving" @update:model-value="error=''" />
      </div>
      <label class="checklabel">在其他应用中也能切换
        <input class="switch" type="checkbox" :checked="global && !!key" :disabled="saving || !key || (!status?.supported && !global)"
          @change="global=($event.target as HTMLInputElement).checked;error=''">
      </label>
      <p v-if="!status?.supported" class="muted">当前系统仅支持应用内快捷键。</p>
      <p v-else class="muted">{{ !key ? '保存后停用窗口快捷键。' : global ? '保存后登记全局快捷键。窗口隐藏或最小化时不切换。' : '仅在待办窗口内生效。开启上方开关可全局使用。' }}</p>
      <p v-if="error" role="alert" class="panel-error">{{ error }}</p>
      <div class="actions">
        <button type="button" :disabled="saving" @click="dialog?.close()">取消</button>
        <button type="submit" class="primary" :disabled="saving || (!!key && global && !status?.supported)">保存循环快捷键</button>
      </div>
    </form>
  </dialog>
</template>
<style scoped>
.cycle { display: inline-flex; align-items: center; gap: 5px; min-height: 25px; padding: 2px 7px; font-size: 12px; color: var(--focus); }
.cycle kbd { color: var(--text); font: 500 12px system-ui; }
dialog { width: min(328px,92%); padding: 16px; max-height: 92vh; background: var(--surface); color: var(--text); border: 1px solid var(--outline); border-radius: 16px; box-shadow: var(--shadow); }
dialog::backdrop { background: rgb(0 0 0 / .28); }
form { display: grid; gap: 10px; font-size: 13px; }
form h3 { margin: 0; font-size: 16px; }
.combo, .checklabel, .actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.combo { background: var(--field); padding: 8px 10px; border-radius: 10px; font-weight: 550; }
.combo > button { flex: 1; min-width: 0; }
.actions button { min-height: 35px; flex: 1; }
.actions button.primary { flex: 1.5; }
</style>
