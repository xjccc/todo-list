<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useScrollActivity } from "./useScrollActivity";
import type { Backup, Snapshot, Task } from "./tasks";
import { compareRestoreTasks } from "./backupPreview";
import UiIcon from "./UiIcon.vue";

const { scrolling, onScroll } = useScrollActivity();
const props = defineProps<{
  preview: Backup | null;
  current: Task[] | null;
  snapshots: Snapshot[];
  busy: boolean;
  issue: string;
}>();
const emit = defineEmits<{ close: []; read: [id: number]; refresh: []; restore: [] }>();
const difference = computed(() => props.preview && props.current ? compareRestoreTasks(props.current,props.preview.tasks) : null);
const dialog = ref<HTMLDialogElement>();
const content = ref<HTMLDivElement>();
const cancel = ref<HTMLButtonElement>();
const selected = ref(props.snapshots[0]?.id);

onMounted(() => dialog.value?.showModal());
watch([() => props.preview, () => props.current, () => props.busy], () => {
  if(props.preview && !props.busy) {
    if(content.value) content.value.scrollTop = 0;
    cancel.value?.focus({preventScroll:true});
  }
}, { flush: "post" });
</script>

<template>
  <dialog ref="dialog" aria-labelledby="backup-title" @cancel.prevent="!busy && emit('close')">
    <div ref="content" class="dialog-content inset-scroll" :class="{ scrolling }" @scroll="onScroll"
      :tabindex="preview ? 0 : undefined" :role="preview ? 'region' : undefined" :aria-label="preview ? '恢复详情' : undefined">
      <template v-if="preview">
        <UiIcon class="warning" name="alert" :size="36" />
        <h2 id="backup-title">恢复 {{ preview.tasks.length }} 条任务？</h2>
        <p>将替换本机全部任务，确认前会再次核对。</p>
        <p class="restore-actions">恢复会停用现有待办绑定的自定义操作，请到执行中心核对。</p>
        <div v-if="difference && current" class="preview-summary">
          <dl class="counts">
            <div><dt>本机清单</dt><dd>{{ current.length }} 条 · 未完成 {{ difference.currentUnfinished }}</dd></div>
            <div><dt>备份清单</dt><dd>{{ preview.tasks.length }} 条 · 未完成 {{ difference.backupUnfinished }}</dd></div>
          </dl>
          <section class="difference" aria-label="恢复差异">
            <p>同一任务 ID 内容不同 {{ difference.changed.length }} 条，恢复时以备份为准。</p>
            <div>
              <h3>将移出清单 {{ difference.removed.length }} 条</h3>
              <ul v-if="difference.removed.length">
                <li v-for="task in difference.removed.slice(0,3)" :key="task.id">{{ task.title }}</li>
                <li v-if="difference.removed.length > 3">另有 {{ difference.removed.length - 3 }} 条</li>
              </ul>
            </div>
            <div>
              <h3>将加入清单 {{ difference.added.length }} 条</h3>
              <ul v-if="difference.added.length">
                <li v-for="task in difference.added.slice(0,3)" :key="task.id">{{ task.title }}</li>
                <li v-if="difference.added.length > 3">另有 {{ difference.added.length - 3 }} 条</li>
              </ul>
            </div>
          </section>
        </div>
        <p v-else role="status">{{ busy ? '正在核对本机清单…' : '未核实本机清单，暂不可确认替换。' }}</p>
        <p class="caption">请勿同时在其他窗口修改。</p>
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
      </template>
      <p v-if="issue" class="panel-error" role="alert">{{ issue }}</p>
    </div>
    <footer>
      <button ref="cancel" :autofocus="!!preview" :disabled="busy" @click="emit('close')">{{ preview ? '取消' : '关闭' }}</button>
      <template v-if="preview">
        <button v-if="current === null" class="primary" :disabled="busy" @click="emit('refresh')">重新核对</button>
        <button v-else class="primary" :disabled="busy" @click="emit('restore')">确认替换</button>
      </template>
      <button v-else-if="selected !== undefined" class="primary" :disabled="busy" @click="emit('read', selected)">查看并恢复</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  overflow:hidden;
  width: min(300px, 92vw); padding: 20px 16px 16px; max-height: calc(100vh - 20px);
  background: var(--surface); color: var(--text); border: 1px solid var(--outline);
  border-radius: 18px; box-shadow: var(--shadow); text-align: center; font-size: 13px;
}
dialog[open] { display:flex; flex-direction:column; }
.dialog-content { min-height:0; overflow-y:auto; }
dialog::backdrop { background: rgb(10 22 35 / .28); }
h2 { font-size: 17px; margin: 0 0 12px; }
p { margin: 0; line-height: 1.55; }
.warning { color: var(--warning); margin: 0 0 12px; }
.caution { text-align: left; padding: 10px 12px; margin-top: 14px; border-radius: 10px; color: var(--warning); background: var(--warning-surface); }
.restore-actions { color: var(--warning); margin-top: 6px; }
.preview-summary { text-align: left; margin-top: 12px; overflow-wrap: anywhere; }
.counts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; margin:0 0 10px; }
.counts > div { padding:8px; background:var(--soft); border-radius:8px; }
.counts dt { color:var(--muted); font-size:12px; }
.counts dd { margin:3px 0 0; font-weight:550; }
.difference { display:grid; gap:8px; }
.difference h3 { margin:0; font-size:13px; }
.difference ul { margin:4px 0 0; padding-left:17px; line-height:1.5; }
.difference p,.caption { color:var(--muted); }
.caption { margin-top:12px; text-align:left; font-size:12px; }
.panel-error { margin-top:8px; color:var(--warning); overflow-wrap:anywhere; }
.snapshots { max-height: 48vh; }
label { display: flex; align-items: center; gap: 10px; padding: 10px 6px; border-top: 1px solid var(--line); cursor: pointer; }
label:hover { background: var(--hover); }
input { margin: 0; width: 16px; height: 16px; }
small { margin-left: auto; padding: 3px 8px; color: var(--muted); background: var(--soft); border-radius: 7px; font-size: 12px; }
input:checked ~ small { color: var(--accent); background: var(--tint); }
footer { display: flex; flex-shrink:0; gap: 10px; margin-top: 20px; }
button { flex: 1; min-height: 36px; font-weight: 550; }
button:not(.primary) { background: var(--subtle); border: 1px solid var(--outline); }
@media (max-height:480px) {
  .warning { display:none; }
  dialog { padding-top:14px; }
  footer { margin-top:10px; }
}
</style>
