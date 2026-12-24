<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WindowMaterial } from "./desktop";
import type { Theme, Surface } from "./preferences";
import { localDay, type Task } from "./tasks";
import { loadEffect, playDueEffect } from "./reminders";
import ReminderEffect from "./ReminderEffect.vue";

interface Reminder {
  task: Task;
  material: WindowMaterial;
  surface: Surface;
  theme: Theme;
}

const current = shallowRef<Reminder | null>(null);
const task = computed(() => current.value?.task);
const effect = shallowRef(loadEffect());
const replay = ref(0);
const still = ref(false);
const played = new Set<string>();
const acknowledge = ref<HTMLButtonElement>();
const dismissing = ref(false);
function focusAction() {
  acknowledge.value?.focus({ preventScroll: true });
}
const error = ref("");
const readFailed = ref(false);
let timer: number | undefined;
let generation = 0;
let unlisten: UnlistenFn | undefined;
let closed = false;

function present(next: Task) {
  const key = ++replay.value;
  const spec = loadEffect();
  effect.value = spec;
  const deadline = JSON.stringify([next.id, next.dueDate, next.dueTime]);
  // An earlier deadline can temporarily displace an unacknowledged task.
  const repeated = played.has(deadline);
  still.value = repeated || !("html" in spec);
  if (repeated) return;
  played.add(deadline);
  if ("html" in spec || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  void playDueEffect(spec, next).catch(() => {
    if (!closed && key === replay.value) {
      still.value = false;
      replay.value++;
    }
  });
}

async function refresh() {
  const request = ++generation;
  window.clearTimeout(timer);
  try {
    const next = await invoke<Reminder | null>("reminder_current");
    if (closed || request !== generation) return;
    readFailed.value = false;
    const before = task.value;
    if (!next || next.task.id !== before?.id || next.task.dueDate !== before.dueDate || next.task.dueTime !== before.dueTime) {
      error.value = "";
      if (next) present(next.task);
      else played.clear();
    }
    current.value = next;
  } catch {
    if (closed || request !== generation) return;
    readFailed.value = true;
  }
  // The native scheduler wakes idle windows. While visible, also recover from
  // a missed event and refresh presentation settings without replaying.
  if (current.value || readFailed.value || !unlisten) timer = window.setTimeout(refresh, 1500);
}

async function dismiss(event: MouseEvent) {
  // A double click may straddle two different tasks in the same window.
  if (event.detail > 1 || dismissing.value || !task.value) return;
  const { id, dueDate, dueTime } = task.value;
  dismissing.value = true;
  try {
    await invoke("reminder_dismiss", { id, dueDate, dueTime });
  } catch (reason) {
    if (task.value?.id === id && task.value.dueDate === dueDate && task.value.dueTime === dueTime)
      error.value = String(reason);
  } finally {
    if (!closed) await refresh();
    dismissing.value = false;
    if (!closed && document.hasFocus()) await nextTick(focusAction);
  }
}

onMounted(async () => {
  window.addEventListener("focus", focusAction);
  try {
    unlisten = await listen("reminder-changed", refresh);
  } catch {
    // Poll if the native event subscription is unavailable.
  }
  if (closed) unlisten?.();
  else await refresh();
});
onBeforeUnmount(() => {
  window.removeEventListener("focus", focusAction);
  closed = true;
  unlisten?.();
  window.clearTimeout(timer);
});
</script>

<template>
  <main class="reminder-window" :data-theme="current?.theme ?? 'system'"
    :data-surface="current?.surface"
    :data-material="current && current.surface !== 'opaque' ? current.material : 'opaque'">
    <template v-if="task">
      <div class="caption">到期提醒 <time>{{ task.dueDate === localDay() ? '今天' : task.dueDate }} {{ task.dueTime }}</time></div>
      <div class="effect"><ReminderEffect :key="replay" :effect="effect" :still="still" /></div>
      <h1 :title="task.title">{{ task.title }}</h1>
      <button ref="acknowledge" class="primary" :disabled="dismissing" @keydown.enter="$event.repeat && $event.preventDefault()" @click="dismiss">知道了</button>
    </template>
    <p v-if="readFailed || error" role="alert" class="panel-error">{{ readFailed ? "暂时无法读取提醒，正在重试…" : error }}</p>
  </main>
</template>

<style scoped>
.reminder-window {
  display: flex; flex-direction: column; align-items: stretch; gap: 6px;
  height: 100%; padding: 13px 18px 15px; border-radius: 16px;
  background: var(--base); color: var(--text); box-shadow: inset 0 0 0 1px var(--outline);
}
.reminder-window[data-material="liquidGlass"] { background: var(--glass); }
.reminder-window[data-material="vibrancy"] { background: var(--vibrant); }
.reminder-window[data-material="mica"] { background: var(--mica); }
.reminder-window[data-surface="dense"]:not([data-material="opaque"]) { background: color-mix(in srgb, var(--base) 96%, transparent); }
@media (prefers-contrast: more), (prefers-reduced-transparency: reduce), (forced-colors: active) {
  .reminder-window[data-material][data-surface] { background: var(--base); }
}
.caption { display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 600; }
time { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.effect { flex: 1; min-height: 0; }
h1 { text-align: center; font-size: 17px; line-height: 22px; margin: 0 -10px 5px; padding-inline: 10px; max-height: 44px; scrollbar-width: thin; overflow: auto; overflow-wrap: anywhere; }
.panel-error { margin: 0; font-size: 12px; max-height: 44px; overflow: auto; }
</style>
