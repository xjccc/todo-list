<script setup lang="ts">
import { shallowRef, watch } from "vue";
import { useActivationGuard } from "./useActivationGuard";
import type { BugLink } from "./yunxiao";

const props = defineProps<{ links: BugLink[]; disabled: boolean; collapsed: boolean }>();
const emit = defineEmits<{ unlink: [link: BugLink] }>();
const { guard, locked } = useActivationGuard();
const selected = shallowRef<BugLink>();
function matches(link: BugLink) {
  const prior = selected.value;
  return prior && prior.taskId === link.taskId && prior.url === link.url && prior.status === link.status
    && prior.number === link.number && prior.title === link.title;
}
function active(link: BugLink) {
  return link.status === "处理中" || link.status === "等待开始";
}
watch(() => props.links, links => {
  if (selected.value && !links.some(matches)) selected.value = undefined;
});
function stop(link: BugLink, event: MouseEvent, confirm = false) {
  if (props.disabled || locked.value || event.detail > 1 || !active(link) || !props.links.includes(link)) return;
  guard();
  if (!confirm) {
    selected.value = link;
    return;
  }
  if (!matches(link)) return;
  selected.value = undefined;
  emit("unlink", link);
}
</script>

<template>
  <details :open="!collapsed" @toggle="selected=undefined" @pointerdown.capture="locked && guard()">
    <summary>云效联动（{{ links.length }}）</summary>
    <section v-for="link in links" :key="link.taskId" :aria-label="link.number">
      <div class="heading"><strong>{{ link.number }}</strong><span :class="{ danger: /失败|待核对/.test(link.status) }">{{ link.status }}</span></div>
      <div :title="link.url">{{ link.title }}</div>
      <p v-if="link.detail">{{ link.detail }}</p>
      <template v-if="active(link)">
        <template v-if="matches(link)">
          <p>停止后不再更新云效，已发出的操作不会撤回。</p>
          <footer>
            <button type="button" :disabled="disabled || locked" @click="selected=undefined">取消</button>
            <button type="button" :disabled="disabled || locked" class="danger" @click="stop(link, $event, true)">确认停止联动</button>
          </footer>
        </template>
        <button v-else type="button" :disabled="disabled || locked" @click="stop(link, $event)">停止联动</button>
      </template>
    </section>
  </details>
</template>

<style scoped>
section { margin-top: 7px; user-select: text; }
.heading { display: flex; justify-content: space-between; gap: 6px; color: var(--brand-ink); }
.heading span { flex: none; max-width: 60%; font-size: 12px; }
.danger { color: var(--danger); }
</style>
