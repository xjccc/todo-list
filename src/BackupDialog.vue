<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import type { Backup, Snapshot } from "./tasks";
import UiIcon from "./UiIcon.vue";

const { scrolling, onScroll } = useScrollActivity();
const props = defineProps<{
  preview: Backup | null;
  snapshots: Snapshot[];
  busy: boolean;
  issue: string;
}>();
const emit = defineEmits<{ close: []; read: [id: number]; restore: [] }>();
const dialog = ref<HTMLDialogElement>();
const cancel = ref<HTMLButtonElement>();
const selected = ref(props.snapshots[0]?.id);

onMounted(() => dialog.value?.showModal());
watch(() => props.preview, () => cancel.value?.focus(), { flush: "post" });
</script>

<template>
  <dialog ref="dialog" aria-labelledby="backup-title" @cancel.prevent="!busy && emit('close')">
    <template v-if="preview">
      <UiIcon class="warning" name="alert" :size="36" />
      <h2 id="backup-title">恢复 {{ preview.tasks.length }} 条任务？</h2>
      <p>将替换本机清单中的全部任务。</p>
      <p class="caution">恢复前会自动备份现有清单。恢复失败时保留原数据。</p>
    </template>
    <template v-else>
      <h2 id="backup-title">本机快照</h2>
      <p v-if="!snapshots.length">还没有快照。</p>
      <div v-else class="snapshots inset-scroll" :class="{ scrolling }" @scroll="onScroll" role="radiogroup" aria-label="最近 7 份快照">
        <label v-for="snapshot in snapshots" :key="snapshot.id">
          <input type="radio" name="snapshot" :value="snapshot.id" v-model="selected" :disabled="busy">
          {{ snapshot.day }}<small>{{ snapshot.kind === 'daily' ? '每日' : '恢复前' }}</small>
        </label>
      </div>
      <p v-if="issue" class="panel-error" role="alert">{{ issue }}</p>
    </template>
    <footer>
      <button ref="cancel" :autofocus="!!preview" :disabled="busy" @click="emit('close')">{{ preview ? '取消' : '关闭' }}</button>
      <button v-if="preview" class="primary" :disabled="busy" @click="emit('restore')">确认替换</button>
      <button v-else-if="selected !== undefined" class="primary" :disabled="busy" @click="emit('read', selected)">查看并恢复</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(300px, 92vw); padding: 20px 16px 16px; max-height: calc(100vh - 20px);
  background: var(--surface); color: var(--text); border: 1px solid var(--outline);
  border-radius: 18px; box-shadow: var(--shadow); text-align: center; font-size: 13px;
}
dialog::backdrop { background: rgb(10 22 35 / .28); }
h2 { font-size: 17px; margin: 0 0 12px; }
p { margin: 0; line-height: 1.55; }
.warning { color: var(--warning); margin: 0 0 12px; }
.caution { text-align: left; padding: 10px 12px; margin-top: 14px; border-radius: 10px; color: var(--warning); background: var(--warning-surface); }
.snapshots { max-height: 48vh; }
label { display: flex; align-items: center; gap: 10px; padding: 10px 6px; border-top: 1px solid var(--line); cursor: pointer; }
label:hover { background: var(--hover); }
input { margin: 0; width: 16px; height: 16px; }
small { margin-left: auto; padding: 3px 8px; color: var(--muted); background: var(--soft); border-radius: 7px; font-size: 12px; }
input:checked ~ small { color: var(--accent); background: var(--tint); }
footer { display: flex; gap: 10px; margin-top: 20px; }
button { flex: 1; min-height: 36px; font-weight: 550; }
button:not(.primary) { background: var(--subtle); border: 1px solid var(--outline); }
</style>
