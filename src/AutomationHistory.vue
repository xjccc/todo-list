<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { statuses, type Run } from "./automation";
import { groupRuns, previewHistory, type HistoryPreview, type HistoryScope } from "./automationHistory";
import { useActivationGuard } from "./useActivationGuard";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  runs: Run[];
  disabled: boolean;
  busy: boolean;
  taskTitle: (id: string) => string;
  stepProgress: (run: Run) => string;
}>();
const emit = defineEmits<{
  remove: [scope: HistoryScope, preview: HistoryPreview];
  guard: [];
}>();
const groups = computed(() => groupRuns(props.runs));
const eligible = computed(() => groups.value.flatMap(g => g.removable && g.id ? [g.id] : []));
const expanded = ref(new Set<string>());
const menu = ref<number>();
const managing = ref(false);
const cleaning = ref(false);
const selected = ref<number[]>([]);
const allSelected = computed(() => !!eligible.value.length && eligible.value.length === selected.value.length);
const request = shallowRef<HistoryScope>();
const preview = shallowRef<HistoryPreview>();
const single = computed(() => {
  const scope = request.value;
  if (scope?.kind !== "selected" || scope.ids.length !== 1) return;
  return groups.value.find(group => group.id === scope.ids[0])?.latest;
});
const failure = ref("");
const cancelButton = ref<HTMLButtonElement>();
const { locked, guard } = useActivationGuard();
const active = computed(() => managing.value || !!request.value);
const blocked = computed(() => props.disabled || locked.value || props.busy);

function cancel() {
  if (props.busy) return;
  if (request.value) {
    request.value = preview.value = undefined;
    failure.value = "";
  } else if (cleaning.value) cleaning.value = false;
  else if (managing.value) {
    managing.value = false;
    selected.value = [];
  } else if (menu.value) menu.value = undefined;
  else return false;
  emit("guard");
  return true;
}
defineExpose({ active, cancel });

// The list refreshes periodically. Do not carry a selection over a retry,
// an active group, or an entry that fell out of the visible list.
watch(groups, (current, previous) => {
  const latest = new Map(previous.map(g => [g.id, g.latest.id]));
  const unchanged = new Set(current.filter(g => g.removable && g.latest.id === latest.get(g.id)).map(g => g.id));
  if (!unchanged.has(menu.value)) menu.value = undefined;
  selected.value = selected.value.filter(id => unchanged.has(id));
});
onBeforeUnmount(() => { request.value = undefined; });

function showSteps(group: ReturnType<typeof groupRuns>[number]) {
  if (expanded.value.has(group.key)) return group.steps;
  const run = group.latest;
  // Never hide an approval, recovery prompt or uncertain result.
  return group.steps.length === 1 || !group.removable || run.canResume || run.status === "unknown"
    ? [run] : [];
}
function toggleSteps(key: string, event: MouseEvent) {
  if (event.detail > 1) return;
  emit("guard");
  if (expanded.value.delete(key)) return;
  expanded.value.add(key);
  const card = (event.currentTarget as HTMLButtonElement).closest("article");
  const panel = card?.closest(".panel-scroll");
  if (!card || !panel) return;
  nextTick(() => {
    const bounds = panel.getBoundingClientRect();
    const content = card.getBoundingClientRect();
    if (content.bottom > bounds.bottom || content.top < bounds.top)
      panel.scrollTop += content.top - bounds.top - 3;
  });
}
function manage() {
  if (blocked.value) return;
  menu.value = undefined;
  managing.value = true;
}
async function ask(scope: HistoryScope, event: MouseEvent) {
  if (blocked.value || request.value || event.detail > 1) return;
  if (scope.kind === "selected" && (!scope.ids.length || scope.ids.some(id => !eligible.value.includes(id)))) return;
  menu.value = undefined;
  request.value = scope;
  nextTick(() => cancelButton.value?.focus());
  try {
    const result = await previewHistory(scope);
    if (request.value !== scope) return;
    preview.value = result;
    guard();
  } catch (error) {
    if (request.value === scope) failure.value = String(error);
  }
}
function confirm(event: MouseEvent) {
  if (blocked.value || event.detail > 1 || !request.value || !preview.value?.count) return;
  guard();
  emit("remove", request.value, preview.value);
}
</script>

<template>
  <template v-if="request">
    <div class="panel-scroll confirmation">
      <p v-if="failure" role="alert" class="panel-error">{{ failure }}</p>
      <p v-else-if="!preview" role="status">正在核对执行记录…</p>
      <p v-else-if="!preview.count" role="status">没有符合条件的已结束记录。</p>
      <template v-else>
        <strong>删除 {{ preview.count }} 条执行记录？</strong>
        <p v-if="single">{{ single.name }} · {{ single.scheduledAt }}</p>
        <p v-if="request.kind !== 'selected'">{{ request.kind === "all" ? "全部已结束的记录" : request.days + " 天前已结束的记录" }}，包括列表外的历史。</p>
        <p>整次执行的详情和输出将从本机删除，无法恢复。保留待办和操作配置，不撤销外部操作。</p>
        <p v-if="preview.resumable" class="warning">{{ preview.resumable }} 条记录仍可继续（含待登录），删除后无法续做。</p>
        <p v-if="preview.unknown" class="warning">{{ preview.unknown }} 条记录的结果待核对，外部操作可能已经生效。</p>
      </template>
    </div>
    <footer>
      <button ref="cancelButton" type="button" :disabled="busy" @click="cancel">取消</button>
      <button v-if="preview?.count" type="button" class="danger" :disabled="blocked"
        @pointerdown="locked && guard()" @click="confirm">{{ busy ? "删除中…" : "确认删除" }}</button>
    </footer>
  </template>
  <template v-else-if="cleaning">
    <div class="panel-scroll">
      <strong>批量清理</strong>
      <p>按结束时间清理本机历史，包含列表外的记录。旧记录按显示时间计算。</p>
      <div class="age">
        <button type="button" :disabled="blocked" @click="ask({kind:'older', days:7}, $event)">7 天前</button>
        <button type="button" :disabled="blocked" @click="ask({kind:'older', days:30}, $event)">30 天前</button>
        <button type="button" :disabled="blocked" @click="ask({kind:'all'}, $event)">全部已结束</button>
      </div>
    </div>
    <footer><button type="button" @click="cancel">取消</button></footer>
  </template>
  <template v-else>
    <div v-if="groups.some(group => group.id)" class="tools">
      <span>{{ managing ? "仅可选择已结束的记录" : "当前显示 " + groups.length + " 条" }}</span>
      <button v-if="!managing" type="button" :disabled="blocked" @click="manage">管理</button>
      <button v-else type="button" :disabled="blocked" @click="cleaning=true">批量清理</button>
    </div>
    <div class="panel-scroll">
      <slot v-if="!managing" name="before"/>
      <article v-for="group in groups" :key="group.key" :data-group-id="group.id"
        :class="{pending:group.latest.status==='pending', chosen:group.id && selected.includes(group.id)}">
        <div class="line">
          <input v-if="managing" type="checkbox" v-model="selected" :value="group.id"
            :disabled="!group.removable || disabled" :aria-label="'选择 ' + group.latest.name + ' ' + group.latest.scheduledAt">
          <strong>{{ group.latest.name }}</strong>
          <span role="status" :class="{ danger:group.latest.status==='failed', warning:group.latest.status==='unknown' }">
            {{ statuses[group.status] }}
          </span>
          <button v-if="!managing && group.removable" type="button" aria-label="更多操作" :disabled="blocked"
            :aria-expanded="menu===group.id" @click="menu=menu===group.id ? undefined : group.id">
            <UiIcon name="ellipsis" :size="17"/>
          </button>
        </div>
        <button v-if="menu && menu===group.id && group.removable" type="button" class="remove danger" :disabled="blocked"
          @click="ask({kind:'selected', ids:[menu]}, $event)">删除记录</button>
        <p>{{ taskTitle(group.latest.taskId) }}</p>
        <div class="metadata">
          <p>{{ group.latest.scheduledAt }} · {{ stepProgress(group.latest) }}</p>
          <button v-if="!managing && group.steps.length>1" type="button" :aria-expanded="expanded.has(group.key)"
            @click="toggleSteps(group.key, $event)">{{ expanded.has(group.key) ? "收起步骤" : "展开步骤" }}</button>
        </div>
        <template v-if="!managing">
          <div class="step" v-for="run in showSteps(group)" :key="run.id">
            <strong v-if="(group.steps.length>1 && expanded.has(group.key)) || group.status!==run.status && run===group.latest">第 {{ run.stepIndex + 1 }} 步 · {{ statuses[run.status] }}</strong>
            <slot :run="run"/>
          </div>
        </template>
      </article>
    </div>
    <footer v-if="managing">
      <button type="button" :disabled="!eligible.length || disabled" @click="selected=allSelected ? [] : [...eligible]">{{ allSelected ? "取消全选" : "全选" }}</button>
      <button type="button" class="danger" :disabled="blocked || !selected.length" @click="ask({kind:'selected', ids:[...selected]}, $event)">删除（{{ selected.length }}）</button>
      <button type="button" @click="cancel">取消</button>
    </footer>
  </template>
</template>

<style scoped>
.tools, .metadata, .line { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
.tools, .line span { font-size: 12px; color: var(--muted); }
.tools, .line button, .metadata button, .line span, .line input { flex: none; }
.tools button, .line button, .metadata button, .remove { min-height: 24px; padding: 3px 6px; font-size: 12px; }
.tools button, .metadata button { color: var(--brand-ink); }
.line strong { flex: 1; min-width: 0; font-size: 14px; }
.line button { display: grid; place-items: center; color: var(--muted); }
.line input { width: 16px; height: 16px; margin: 0 3px 0 0; }
article, .step { display: grid; grid-template-columns: minmax(0,1fr); gap: 6px; }
article { padding: 5px 2px; }
article.pending { border: 1px solid var(--selection-border); border-radius: var(--radius-group); padding: 9px; }
article.chosen { background: var(--selection-bg); border-radius: var(--radius-group); }
.pending .line span { color: var(--brand-ink); font-weight: 600; }
.step:empty { display: none; }
.step + .step { border-top: 1px solid var(--line); padding-top: 7px; }
.step strong { font-size: 12px; }
.remove { justify-self: end; background: var(--error-surface); }
.age { display: flex; gap: 4px; }
.age button { flex: 1; background: var(--soft); min-height: 32px; padding: 4px; font-size: 12px; }
button.danger, span.danger { color: var(--danger); }
p.warning, span.warning { color: var(--warning); }
</style>
