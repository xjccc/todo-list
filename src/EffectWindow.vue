<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { defaultTuning, parseEffect, type ScreenEffect } from "./reminderEffect";
import { soundEnabled } from "./reminders";
import ReminderEffect from "./ReminderEffect.vue";

interface Playback {
  id: number;
  spec: ScreenEffect;
}

const playing = shallowRef<Playback | null>(null);
let revision = 0;
let unlisten: UnlistenFn | undefined;
let closed = false;

async function refresh() {
  const request = ++revision;
  try {
    const current = await invoke<Playback | null>("effect_current");
    if (closed || request !== revision || playing.value?.id === current?.id) return;
    if (!current) {
      playing.value = null;
      return;
    }
    const spec = parseEffect(current.spec);
    if ("html" in spec) throw new Error("HTML 仅支持卡片预览");
    playing.value = { id: current.id, spec };
  } catch {
    if (request === revision) playing.value = null;
  }
}

function finish(id: number) {
  if (id !== playing.value?.id) return;
  playing.value = null;
  // A native timeout also dismisses the overlay after an interrupted render.
  void invoke("effect_finished", { id }).catch(() => {});
}

function cue(id: number, cue: "wind" | "hit") {
  if (id !== playing.value?.id || !soundEnabled()) return;
  void invoke("effect_cue", { id, cue }).catch(error => console.warn("系统提示音不可用", error));
}

onMounted(async () => {
  try {
    unlisten = await listen("effect-changed", refresh);
  } catch {
    // Visibility changes still wake the overlay when event setup fails.
    if (!closed) document.addEventListener("visibilitychange", refresh);
  }
  if (closed) unlisten?.();
  else await refresh();
});

onBeforeUnmount(() => {
  closed = true;
  unlisten?.();
  document.removeEventListener("visibilitychange", refresh);
});
</script>

<template>
  <div v-if="playing" :key="playing.id" class="screen-effect"
    :style="{ animationDuration: playing.spec.duration + 's', '--dim': (playing.spec.tuning ?? defaultTuning).dim / 100 }" aria-hidden="true">
    <ReminderEffect :effect="playing.spec" fullscreen
      @cue="cue(playing.id, $event)" @finished="finish(playing.id)" />
  </div>
</template>

<style scoped>
.screen-effect {
  position: fixed; inset: 0; pointer-events: none;
  background: radial-gradient(ellipse at center, rgb(10 11 16 / calc(var(--dim) * .69)), rgb(5 6 10 / calc(var(--dim) * 1.31)));
  animation: reveal linear both;
}
@keyframes reveal {
  from, to { opacity: 0; }
  8%, 85% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .screen-effect { opacity: 0; animation: none; }
}
</style>
