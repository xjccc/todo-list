<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WindowMaterial } from "./desktop";
import type { Theme, Surface } from "./preferences";
import { wallMinutes } from "./tasks";
import { loadEffect, playDueEffect, type ReminderAction, type ReminderEntry } from "./reminders";
import { reminderHint } from "./intent";
import ReminderEffect from "./ReminderEffect.vue";
import UiIcon from "./UiIcon.vue";

interface Reminder extends ReminderEntry {
  now: string;
  material: WindowMaterial;
  surface: Surface;
  theme: Theme;
}

const current = shallowRef<Reminder | null>(null);
const task = computed(() => current.value?.task);
const steps = computed(() => task.value?.schedule?.checklist ?? []);
const remaining = computed(() => {
  const card = current.value;
  if (!card || card.followUp || !card.task.dueDate || !card.task.dueTime) return 0;
  return wallMinutes(card.task.dueDate, card.task.dueTime) - wallMinutes(card.now.slice(0, 10), card.now.slice(11));
});
const hint = computed(() => {
  const card = current.value;
  return card && reminderHint(card.task, remaining.value, card.followUp);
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

function present(card: Reminder) {
  const occurrence = card.occurrence;
  const key = ++replay.value;
  const spec = loadEffect();
  effect.value = spec;
  // An earlier deadline can temporarily displace an unacknowledged task.
  // After quiet hours or sleep, show the queued cards one at a time
  // without a burst of fullscreen effects, sounds or animated HTML.
  const silent = played.has(occurrence) || card.fireAt < card.now;
  still.value = silent || !("html" in spec);
  if (silent) return;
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
      if (next) present(next);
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


let pressedToken: string | undefined;
function rememberPress() {
  pressedToken = current.value?.token;
}
let spaceToken: string | undefined;
function ignoreHeldKey(event: KeyboardEvent) {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  if (!event.repeat && event.key === " ") spaceToken = current.value?.token;
}
function releaseStep(event: KeyboardEvent) {
  // Checklist rows preserve focus on updates. Do not apply a held Space
  // to a replacement step at the same index after a main-window edit.
  if (event.key !== " ") return;
  if (spaceToken !== current.value?.token) event.preventDefault();
  spaceToken = undefined;
}
async function answer(action: ReminderAction | { index: number; done: boolean }, event: MouseEvent) {
  const token = current.value?.token;
  // Never act on a different card after a double click, or if a card changed
  // between pointer-down and pointer-up. Keyboard activations have detail 0.
  if (!token || readFailed.value || dismissing.value || event.detail > 1 ||
      (event.detail === 1 && pressedToken !== token)) return;
  dismissing.value = true;
  try {
    if (typeof action === "string") await invoke("reminder_dismiss", { token, action });
    else await invoke("reminder_check", { token, ...action });
  } catch (reason) {
    if (current.value?.token === token) error.value = String(reason);
  } finally {
    if (!closed) await refresh();
    dismissing.value = false;
    if (!closed && document.hasFocus() && typeof action === "string") await nextTick(focusAction);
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
    <template v-if="task && hint">
      <div class="caption">
        <span class="scene" role="img" :aria-label="hint.label" :title="hint.label">
          <UiIcon :name="hint.icon" :size="19" />
        </span>
        <span class="status" :class="{ overdue: remaining < 0 }">{{ caption }}</span>
        <time>{{ moment }}</time>
      </div>
      <div class="message" aria-live="polite" :class="{ preparing: steps.length }">
        <div v-if="!steps.length || 'html' in effect" class="effect" :class="{ custom: 'html' in effect }">
          <ReminderEffect :key="replay" :effect="effect" :still="still" />
        </div>
        <div :key="current?.occurrence" class="content">
          <h1 :title="task.title">{{ task.title }}</h1>
          <p v-if="hint.text">{{ hint.text }}</p>
          <div v-if="steps.length" class="checklist" role="group" aria-label="准备清单"
            @pointerdown.capture="rememberPress" @keydown="ignoreHeldKey" @keyup="releaseStep">
            <button v-for="(item,index) in steps" :key="index" type="button" role="checkbox"
              :aria-checked="item.done" :aria-disabled="dismissing || readFailed" :title="item.text"
              @click="answer({index,done:!item.done},$event)">
              <span><UiIcon v-if="item.done" name="check" :size="13" /></span>
              {{ item.text }}
            </button>
          </div>
        </div>
      </div>
      <!-- Space activates on keyup. A replacement card must not inherit a held button. -->
      <div :key="current?.token" class="actions" @pointerdown.capture="rememberPress" @keydown="ignoreHeldKey">
        <button ref="acknowledge" :disabled="dismissing || readFailed" @click="answer('dismiss', $event)">知道了</button>
        <button class="later" :disabled="dismissing || readFailed" @click="answer('snooze', $event)">
          <UiIcon name="timer" :size="15" />
          {{ remaining > 0 && remaining < 10 ? '到期时再提醒' : '10 分钟后再提醒' }}
        </button>
        <button class="primary" :disabled="dismissing || readFailed" @click="answer('complete', $event)">
          <UiIcon name="check" :size="16" />完成
        </button>
      </div>
    </template>
    <p v-if="readFailed || error" role="alert" class="panel-error">{{ readFailed ? "暂时无法读取提醒，正在重试…" : error }}</p>
  </main>
</template>

<style scoped>
.reminder-window {
  display: flex; flex-direction: column; gap: 8px;
  height: 100%; padding: 13px 16px 15px; border-radius: 18px;
  background: var(--base); color: var(--text); box-shadow: inset 0 0 0 1px var(--outline);
}
.reminder-window[data-material="liquidGlass"] { background: var(--glass); }
.reminder-window[data-material="vibrancy"] { background: var(--vibrant); }
.reminder-window[data-material="mica"] { background: var(--mica); }
.reminder-window[data-surface="dense"]:not([data-material="opaque"]) { background: color-mix(in srgb, var(--base) 96%, transparent); }
@media (prefers-contrast: more), (prefers-reduced-transparency: reduce), (forced-colors: active) {
  .reminder-window[data-material][data-surface] { background: var(--base); }
}
.caption {
  display: flex; align-items: center; gap: 8px;
  font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums;
}
.scene {
  position: relative; flex: none; display: grid; place-items: center; width: 34px; height: 34px;
  background: var(--brand-soft); color: var(--brand-ink); border-radius: 50%;
}
.scene::after {
  content: ""; position: absolute; top: -1px; right: 0; width: 10px; height: 10px;
  background: currentColor; clip-path: polygon(50% 0, 64% 36%, 100% 50%, 64% 64%, 50% 100%, 36% 64%, 0 50%, 36% 36%);
}
.status { color: var(--brand-ink); overflow-wrap: anywhere; }
.overdue { color: var(--danger); }
time { margin-left: auto; white-space: nowrap; }
.message { flex: 1; min-height: 0; display: flex; flex-direction: column; justify-content: center; gap: 5px; text-align: center; }
.effect { flex: 1; min-height: 0; }
.effect:not(.custom) { max-height: 62px; }
.content { overflow: auto; scrollbar-width: thin; padding: 2px; display: grid; gap: 4px; }
.preparing .effect { min-height: 30px; }
.preparing h1 { font-size: 17px; line-height: 22px; }
.checklist { display: grid; gap: 2px; }
.checklist button {
  display: flex; gap: 7px; align-items: center; text-align: start; padding: 6px 8px;
  background: var(--soft); font-size: 13px; line-height: 18px; overflow-wrap: anywhere;
}
.checklist button:focus-visible { outline-offset: -2px; }
.checklist button[aria-checked=true] { text-decoration: line-through; color: var(--muted); }
.checklist span { flex: none; width: 16px; height: 16px; display: grid; place-items: center; border-radius: 5px; border: 1px solid var(--control-border); }
.checklist button[aria-checked=true] span { background: var(--accent-fill); color: var(--accent-text); border-color: var(--accent-fill); }
h1 {
  margin: 0; font-size: 20px; font-weight: 650; line-height: 26px;
  padding-inline: 4px; overflow-wrap: anywhere;
}
.message p { overflow-wrap: anywhere; margin: 0; font-size: 13px; line-height: 18px; color: var(--muted); }
.actions { display: grid; grid-template-columns: 1fr 2fr 1.1fr; gap: 6px; }
.actions button {
  display: flex; align-items: center; justify-content: center; gap: 4px;
  min-height: 38px; padding: 4px 2px; font-size: 13px; white-space: nowrap; border-radius: 10px;
}
.actions .later { background: var(--brand-soft); color: var(--brand-ink); font-weight: 550; }
.actions .later:hover:enabled { background: color-mix(in srgb, var(--brand) 10%, var(--brand-soft)); }
.panel-error { margin: 0; font-size: 12px; max-height: 44px; overflow: auto; flex: none; }
</style>
