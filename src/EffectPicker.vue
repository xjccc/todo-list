<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import type { EffectChoice, FavoriteEffect } from "./effectLibrary";
import { defaultEffect, effectLabels, type EffectSpec } from "./reminderEffect";
import type { GeneratedEffect } from "./reminders";
import { scenePresets } from "./scenePresets";
import ReminderEffect from "./ReminderEffect.vue";
import UiIcon from "./UiIcon.vue";

const props = defineProps<{
  selection: EffectChoice;
  favorites: FavoriteEffect[];
  generations: GeneratedEffect[];
  disabled: boolean;
}>();
const emit = defineEmits<{ choose: [choice: EffectChoice] }>();
const groups = ["内置", "AI 历史", "收藏"] as const;
type Group = typeof groups[number];
interface Option { label: string; choice: EffectChoice }
const builtins: Option[] = [
  ...Object.keys(effectLabels).map(key => {
    const effect = key as EffectSpec["effect"];
    return { label: effectLabels[effect], choice: { effect: { ...defaultEffect, effect } } };
  }),
  ...scenePresets.map(({ label, effect, prompt }) => ({ label, choice: { effect, prompt } })),
];
const options = computed<Record<Group, Option[]>>(() => ({
  内置: builtins,
  "AI 历史": props.generations.map(choice => ({ label: choice.prompt.trim(), choice })),
  收藏: props.favorites.map(choice => ({ label: choice.name, choice })),
}));
const current = computed(() => {
  const { name, prompt, effect } = props.selection;
  const spec = JSON.stringify(effect);
  for (const group of ["收藏", "AI 历史", "内置"] as const) {
    const index = options.value[group].findIndex(({ choice }) => choice.name === name
      && choice.prompt === prompt && JSON.stringify(choice.effect) === spec);
    if (index >= 0) return { group, index, label: options.value[group][index].label };
  }
  if ("effect" in effect && effect.tuning) {
    const label = effect.tuning.text || (effect.effect === "scene" ? "自定义动效" : effectLabels[effect.effect]);
    return { group: groups[0], index: -1, label: label + " · 已微调" };
  }
  return { group: groups[0], index: -1, label: "html" in effect ? "旧版卡片" : prompt || "自定义动效" };
});
const panel = ref<HTMLDialogElement>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);
const group = ref<Group>(groups[0]);
// Only mount one page of static canvases, even with years of history.
const pageSize = 8;
const page = ref(0);
const offset = computed(() => page.value * pageSize);
const items = computed(() => options.value[group.value]);
const visible = computed(() => items.value.slice(offset.value, offset.value + pageSize));

function changeGroup(value: Group) {
  group.value = value;
  page.value = current.value.group === value && current.value.index >= 0 ? Math.floor(current.value.index / pageSize) : 0;
}

async function show() {
  changeGroup(current.value.group);
  open.value = true;
  await nextTick();
  if (!panel.value || panel.value.open) return;
  panel.value.showModal();
  const selected = panel.value.querySelector<HTMLButtonElement>('.pick[aria-pressed="true"]');
  (selected ?? panel.value.querySelector<HTMLButtonElement>(".pick"))?.focus();
}

function choose(choice: EffectChoice) {
  panel.value?.close();
  emit("choose", choice);
}

function move(event: KeyboardEvent) {
  const buttons = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>(".pick") ?? []);
  const index = buttons.findIndex(button => button === event.target);
  if (index < 0) return;
  const row = group.value === "内置" ? 2 : 1;
  const steps: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: row, ArrowUp: -row };
  if (!Object.hasOwn(steps, event.key)) return;
  event.preventDefault();
  buttons[index + steps[event.key]]?.focus();
}
</script>

<template>
  <button ref="trigger" class="trigger" type="button" aria-label="提醒动效" :aria-description="current.label"
    :title="current.label" aria-haspopup="dialog" :aria-expanded="open" :disabled="disabled" @click="show" @keydown.down.prevent="show">
    <UiIcon :name="current.group === 'AI 历史' ? 'sparkles' : 'layers'" :size="16" />
    <span>{{ current.label }}</span><UiIcon name="chevron-down" :size="16" />
  </button>
  <dialog ref="panel" aria-label="选择提醒动效" @close="open = false; trigger?.focus()" @click.self="panel?.close()">
    <div v-if="open" class="gallery">
      <header><strong>选择动效</strong><button aria-label="关闭动效库" @click="panel?.close()"><UiIcon name="x" :size="16" /></button></header>
      <div class="segments" role="group" aria-label="动效分类">
        <button v-for="key in groups" :key="key" :aria-pressed="group === key" @click="changeGroup(key)">
          {{ key }}<small v-if="key !== '内置'">{{ options[key].length }}</small>
        </button>
      </div>
      <div :key="group + page" class="choices" :class="{ grid: group === '内置' }" @keydown="move">
        <button v-for="({ choice, label }, i) in visible" :key="i" class="pick" :title="label" :aria-label="label"
          :aria-pressed="current.group === group && current.index === offset + i" @click="choose(choice)">
          <span class="art"><ReminderEffect :effect="choice.effect" still /></span>
          <span class="caption"><b>{{ label }}</b><small v-if="'effect' in choice.effect">
            <template v-if="group !== '内置'">{{ choice.effect.effect === 'scene' ? choice.effect.layers.length + ' 层' : effectLabels[choice.effect.effect] }} · </template>{{ choice.effect.duration }} 秒
          </small></span>
          <span v-if="current.group === group && current.index === offset + i" class="tick"><UiIcon name="check" :size="13" /></span>
        </button>
        <p v-if="!items.length" class="muted">{{ group === '收藏' ? '收藏喜欢的动效，就能在这里找到。' : '成功生成的动效会自动保存在这里。' }}</p>
      </div>
      <footer v-if="items.length > pageSize">
        <button :disabled="page === 0" aria-label="上一页" @click="page--"><UiIcon name="chevron-left" :size="16" /></button>
        <span aria-live="polite">{{ page + 1 }} / {{ Math.ceil(items.length / pageSize) }}</span>
        <button :disabled="offset + pageSize >= items.length" aria-label="下一页" @click="page++"><UiIcon name="chevron-right" :size="16" /></button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
button.trigger { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 0 10px; min-height: 36px; }
.trigger span, .caption b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.trigger span { flex: 1; font-weight: 500; }
.trigger svg { color: var(--muted); flex: none; }
dialog { padding: 0; width: min(364px, calc(100% - 24px)); max-height: none;
  border: 1px solid var(--outline); border-radius: var(--radius-panel);
  background: var(--surface); color: var(--text); box-shadow: var(--shadow); }
.gallery { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto minmax(0, 1fr);
  gap: 9px; padding: 12px; max-height: calc(100vh - var(--title-inset, 0px) - 18px); }
header, footer { display: flex; align-items: center; justify-content: space-between; }
header strong { font-size: 16px; padding-left: 2px; }
header button, footer button { padding: 0; display: grid; place-items: center; width: 26px; height: 26px; border: 0; background: transparent; color: var(--muted); }
.segments button { font-size: 13px; gap: 4px; }
.segments button:nth-child(2) { flex-grow: 1.35; }
.segments small { font-size: 12px; font-variant-numeric: tabular-nums; }
.choices { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; overflow: auto; margin: -3px; padding: 3px; overscroll-behavior: contain; scrollbar-width: thin; }
.choices.grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.choices p { padding: 28px 12px; text-align: center; }
button.pick { display: flex; position: relative; gap: 10px; align-items: center; text-align: left; padding: 5px; background: transparent;
  border-radius: var(--radius-group); border: 1px solid transparent; }
.pick:focus-visible { outline-offset: -2px; }
.pick[aria-pressed=false]:hover { background: var(--hover); }
.pick[aria-pressed=true] { border-color: var(--selection-border); background: var(--selection-bg); color: var(--selection-fg); }
.art { display: block; flex: none; width: 66px; height: 44px; overflow: hidden; border-radius: var(--radius-control); background: radial-gradient(ellipse, #27314a, #0d111e); }
.caption { min-width: 0; display: grid; gap: 3px; flex: 1; }
.caption b { font-weight: 550; font-size: 13px; }
.pick[aria-pressed=true] .caption small { color: inherit; }
.caption small, footer { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.tick { display: grid; place-items: center; flex: none; width: 17px; height: 17px; color: var(--accent-text); background: var(--accent-fill); border-radius: 50%; }
.grid .pick { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }
.grid .art { width: 100%; height: clamp(36px, calc(25vh - 75px), 68px); }
.grid .caption { display: flex; padding: 0 3px 1px; justify-content: space-between; align-items: center; }
.grid .caption small { flex: none; }
.grid .tick { position: absolute; right: 9px; top: 9px; }
</style>
