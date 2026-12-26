<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WindowMaterial } from "./desktop";
import type { Theme, Surface } from "./preferences";
import { type Task, wallMinutes } from "./tasks";
import { loadEffect, playDueEffect } from "./reminders";
import ReminderEffect from "./ReminderEffect.vue";

interface Reminder {
  task: Task;
  token: string;
  occurrence: string;
  now: string;
  fireAt: string;
  followUp: boolean;
  material: WindowMaterial;
  surface: Surface;
  theme: Theme;
}

const current = shallowRef<Reminder | null>(null);
const task = computed(() => current.value?.task);
const remaining = computed(() => {
  const card = current.value;
  if (!card || card.followUp || !card.task.dueDate || !card.task.dueTime) return 0;
  return wallMinutes(card.task.dueDate, card.task.dueTime) - wallMinutes(card.now.slice(0, 10), card.now.slice(11));
});
const caption = computed(() => {
  if (current.value?.followUp) return "跟进提醒";
  if (remaining.value > 0) return "还有 " + remaining.value + " 分钟";
  return remaining.value < 0 ? "已逾期 " + -remaining.value + " 分钟" : "到期提醒";
});
const moment = computed(() => {
  const card = current.value;
  if (!card) return "";
  const value = card.followUp ? card.fireAt : card.task.dueDate + " " + card.task.dueTime;
  const day = value.slice(0, 10) === card.now.slice(0, 10) ? "今天" : value.slice(0, 10);
  return day + " " + value.slice(11) + (card.followUp ? " 跟进" : " 截止");
});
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

function present(occurrence: string) {
  const key = ++replay.value;
  const spec = loadEffect();
  effect.value = spec;
  // An earlier deadline can temporarily displace an unacknowledged task.
  const repeated = played.has(occurrence);
  still.value = repeated || !("html" in spec);
  if (repeated) return;
  played.add(occurrence);
  if ("html" in spec || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  void playDueEffect(spec, occurrence).catch(() => {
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
    if (!next || next.token !== current.value?.token) error.value = "";
    if (!next || next.occurrence !== current.value?.occurrence) {
      if (next) present(next.occurrence);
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

type Action = "dismiss" | "snooze" | "complete";
let pressedToken: string | undefined;
function rememberPress() {
  pressedToken = current.value?.token;
}
function ignoreHeldKey(event: KeyboardEvent) {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
}
async function answer(action: Action, event: MouseEvent) {
  const token = current.value?.token;
  // Never act on a different card after a double click, or if a card changed
  // between pointer-down and pointer-up. Keyboard activations have detail 0.
  if (!token || dismissing.value || event.detail > 1 ||
      (event.detail === 1 && pressedToken !== token)) return;
  dismissing.value = true;
  try {
    await invoke("reminder_dismiss", { token, action });
  } catch (reason) {
    if (current.value?.token === token) error.value = String(reason);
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
      <div class="caption">{{ caption }} <time>{{ moment }}</time></div>
      <div class="effect"><ReminderEffect :key="replay" :effect="effect" :still="still" /></div>
      <h1 :title="task.title" aria-live="polite">{{ task.title }}</h1>
      <!-- Space activates on keyup. A replacement card must not inherit a held button. -->
      <div :key="current?.token" class="actions" @pointerdown.capture="rememberPress" @keydown="ignoreHeldKey">
        <button ref="acknowledge" :disabled="dismissing" @click="answer('dismiss', $event)">知道了</button>
        <button class="later" :disabled="dismissing" @click="answer('snooze', $event)">
          {{ remaining > 0 && remaining < 10 ? '到期时再提醒' : '10 分钟后再提醒' }}
        </button>
        <button class="primary" :disabled="dismissing" @click="answer('complete', $event)">完成</button>
      </div>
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
.actions { display: grid; grid-template-columns: 1fr 1.85fr 1fr; gap: 6px; flex: none; }
.actions button { min-height: 36px; padding: 4px 2px; font-size: 13px; white-space: nowrap; }
.actions .later { background-color: var(--subtle); color: var(--focus); font-weight: 550; }
.actions .later:hover:enabled { background-color: var(--hover); }
time { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.effect { flex: 1; min-height: 0; }
h1 { text-align: center; font-size: 17px; line-height: 22px; margin: 0 -10px 5px; padding-inline: 10px; max-height: 44px; scrollbar-width: thin; overflow: auto; overflow-wrap: anywhere; }
.panel-error { margin: 0; font-size: 12px; max-height: 44px; overflow: auto; }
</style>
