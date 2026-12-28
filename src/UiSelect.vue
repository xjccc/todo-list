<script setup lang="ts" generic="T extends string | number">
import { computed, nextTick, ref, useId, watch, watchEffect } from "vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  modelValue: T;
  options: readonly { value: T; label: string; badge?: string; group?: string; disabled?: boolean }[];
  label: string;
  disabled?: boolean;
  searchLabel?: string;
}>();
const emit = defineEmits<{ "update:modelValue": [value: T] }>();
const id = useId();
const trigger = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const target = ref<Element>();
const selected = computed(() => props.options.findIndex(item => item.value === props.modelValue));
const active = ref(-1);
const search = ref<HTMLInputElement>();
const query = ref("");
const visible = computed(() => {
  const filter = query.value.trim().toLowerCase();
  if (!filter) return props.options;
  const matches = props.options.filter(item => item.label.toLowerCase().includes(filter)
    || String(item.value).toLowerCase().includes(filter));
  return matches.length ? matches : props.options.filter(item => item.group?.toLowerCase().includes(filter));
});
watch(query, () => highlight(visible.value.findIndex(item => !item.disabled)));

function position() {
  if (!trigger.value || !list.value) return;
  const box = trigger.value.getBoundingClientRect();
  const margin = 8;
  const gap = 6;
  const below = innerHeight - box.bottom - gap - margin;
  const above = box.top - gap - margin;
  const up = below < (props.searchLabel ? 220 : Math.min(220, list.value.scrollHeight + 2)) && above > below;
  const width = Math.min(innerWidth - 2 * margin, Math.max(props.searchLabel ? 212 : 134, box.width));
  Object.assign(list.value.style, {
    width: width + "px",
    left: Math.max(margin, Math.min(box.left, innerWidth - width - margin)) + "px",
    top: up ? "auto" : box.bottom + gap + "px",
    bottom: up ? innerHeight - box.top + gap + "px" : "auto",
    maxHeight: Math.min(220, up ? above : below) + "px",
  });
}
function close() {
  if (document.activeElement === search.value) trigger.value?.focus({ preventScroll: true });
  target.value = undefined;
  query.value = "";
}
function outside(event: Event) {
  if (event.target instanceof Node && !trigger.value?.contains(event.target) && !list.value?.contains(event.target)) close();
}
watchEffect(cleanup => {
  if (!target.value || !trigger.value) return;
  const visibility = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) close();
  });
  visibility.observe(trigger.value);
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  cleanup(() => {
    visibility.disconnect();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside);
    window.removeEventListener("resize", position);
    window.removeEventListener("scroll", position, true);
  });
});
watch(() => props.disabled, disabled => { if (disabled) close(); });

function highlight(index: number) {
  active.value = index;
  nextTick(() => list.value?.querySelectorAll('[role="option"]')[index]?.scrollIntoView({ block: "nearest" }));
}
async function open() {
  const button = trigger.value;
  if (!button || props.disabled) return;
  // Modal dialogs make all content outside their own subtree inert.
  target.value = button.closest("dialog, .todo") ?? document.body;
  button.focus({ preventScroll: true });
  await nextTick();
  position();
  search.value?.focus({ preventScroll: true });
  highlight(selected.value < 0 ? 0 : selected.value);
}
function choose(index: number) {
  const item = visible.value[index];
  if (!item || item.disabled) return;
  close();
  if (item.value !== props.modelValue) emit("update:modelValue", item.value);
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  const key = event.key;
  if (key === "Tab") return close();
  if (!target.value && key === "Escape") return;
  if (event.target === search.value && [" ", "Home", "End"].includes(key)) return;
  if (!["Enter", " ", "Escape", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!target.value) return open();
  if (key === "Escape") return close();
  if (key === "Enter" || key === " ") return choose(active.value);
  const step = key === "ArrowUp" || key === "End" ? -1 : 1;
  let index = key === "Home" ? 0 : key === "End" ? visible.value.length - 1 : active.value + step;
  while (visible.value[index]?.disabled) index += step;
  if (visible.value[index]) highlight(index);
}
</script>

<template>
  <button ref="trigger" type="button" role="combobox" class="select-trigger" :aria-label="label"
    :disabled="disabled" :value="modelValue" :aria-expanded="!!target" :aria-controls="target ? id : undefined"
    :aria-activedescendant="target && active >= 0 ? id + '-' + active : undefined"
    @click="target ? close() : open()" @keydown="keydown">
    <span class="select-title">{{ options[selected]?.label }}</span>
    <UiIcon name="chevron-down" :size="15" />
    <Teleport v-if="target" :to="target">
      <div ref="list" class="select-list" :class="{ framed: searchLabel }" @click.stop>
        <input v-if="searchLabel" ref="search" v-model="query" :aria-label="searchLabel"
          :placeholder="searchLabel" :aria-controls="id" :aria-activedescendant="active >= 0 ? id + '-' + active : undefined"
          autocomplete="off" @keydown="keydown">
        <div :id="id" class="options" :class="{ framed: !searchLabel }" role="listbox" :aria-label="label" @mousedown.prevent>
          <template v-for="(item, index) in visible" :key="item.value">
            <div v-if="item.group && visible[index-1]?.group!==item.group" class="group" aria-hidden="true">{{ item.group }}</div>
            <div :id="id + '-' + index" role="option" :data-value="item.value"
              :aria-selected="item.value === modelValue" :aria-disabled="item.disabled"
              :class="{ active: index === active }" @pointermove="!item.disabled && (active = index)" @click="choose(index)">
              <span class="select-title">{{ item.label }}</span>
              <small v-if="item.badge">{{ item.badge }}</small>
              <UiIcon v-if="item.value === modelValue" name="check" :size="15" />
            </div>
          </template>
        </div>
        <div v-if="query && !visible.length" role="status" class="group">没有匹配的操作</div>
      </div>
    </Teleport>
  </button>
</template>

<style scoped>
.select-trigger, [role=option] { display: flex; align-items: center; gap: 5px; text-align: left; min-height: 32px; padding: 5px 8px; }
.select-trigger { background: var(--field); border: 1px solid var(--outline); }
.select-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.select-list {
  position: fixed; z-index: 90; display: flex; flex-direction: column;
}
.framed {
  padding: 4px; border-radius: 12px; background: var(--surface); border: 1px solid var(--outline);
  color: var(--text); box-shadow: var(--shadow); font-size: 13px;
}
.select-list input { flex: none; background: var(--field); padding: 6px 8px; margin: 2px 2px 5px; }
.options { overflow-y: auto; overscroll-behavior: contain; }
.group { padding: 5px 8px 3px; color: var(--muted); font-size: 12px; }
[role=option] { border-radius: 8px; cursor: pointer; }
[role=option][aria-selected=true] { color: var(--selection-fg); font-weight: 600; }
[role=option].active { background: var(--selection-bg); }
[role=option][aria-disabled=true] { opacity: .55; cursor: default; }
</style>
