<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { bombImpact, builtInFrames } from "./builtinEffects";
import { sceneFrames } from "./sceneEffects";
import { createBloom } from "./gpuBloom";
import { particleText } from "./particleText";
import { defaultTuning, parseLayers, type ReminderEffect } from "./reminderEffect";

const props = defineProps<{ effect: ReminderEffect; fullscreen?: boolean; still?: boolean; editing?: boolean }>();
const emit = defineEmits<{ finished: []; cue: [kind: "wind" | "hit"] }>();
const canvas = ref<HTMLCanvasElement>();
const halo = ref<HTMLCanvasElement>();
let bloom: ReturnType<typeof createBloom> | undefined;
const fallback = ref(false);
type Context = CanvasRenderingContext2D;
const turn = 2 * Math.PI;

function customFrames(html: string) {
  const layers = parseLayers(html);
  const duration = Math.max(...layers.map(layer => layer.duration + layer.delay));
  function draw(ctx: Context, time: number, still: boolean, width: number, height: number) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const layer of layers) {
      if (!still && time < layer.delay) continue;
      const t = still ? 1 : Math.min(1, (time - layer.delay) / layer.duration);
      ctx.save();
      ctx.translate((layer.left / 100 - .5) * width, (layer.top / 100 - .5) * height);
      switch (layer.animation) {
        case "pop": {
          const scale = 1 - (1 - t) ** 4 * Math.cos(t * 12);
          ctx.scale(scale, scale);
          break;
        }
        case "float": ctx.translate(0, -16 * Math.sin(Math.PI * t)); break;
        case "spin": ctx.rotate(turn * (1 - (1 - t) ** 2)); break;
        case "pulse": {
          const scale = 1 + .15 * Math.sin(turn * 2 * t);
          ctx.scale(scale, scale);
          break;
        }
      }
      ctx.fillStyle = layer.color;
      ctx.font = `600 ${layer.size}px system-ui, sans-serif`;
      ctx.fillText(layer.text, 0, 0);
      ctx.restore();
    }
  }
  return { duration, draw };
}

// Preserve the GL context and clock while sliders change. Each new playback
// still mounts a fresh instance so a reminder can only fire its cues once.
const animation = computed(() => {
  const effect = props.effect;
  if ("html" in effect) return customFrames(effect.html);
  return effect.effect === "scene" ? sceneFrames(effect) : builtInFrames(effect, !!props.fullscreen);
});
const tuning = computed(() => "effect" in props.effect ? props.effect.tuning ?? defaultTuning : defaultTuning);
const text = computed(() => tuning.value.text.trim());
const ink = computed(() => tuning.value.color || "#79dfff");
const letters = computed(() => text.value ? particleText(text.value, ink.value) : null);
const enhanced = computed(() => (props.fullscreen || props.editing) && "effect" in props.effect);

function illuminate(source: HTMLCanvasElement) {
  const target = halo.value;
  if (!target) return;
  if (!tuning.value.glow || reduced.matches) {
    target.hidden = true;
    return;
  }
  if (bloom === undefined) bloom = createBloom(target);
  if (bloom?.render(source, tuning.value.glow / 100)) {
    target.hidden = false;
  } else {
    target.hidden = true;
    bloom?.dispose();
    bloom = null;
    fallback.value = true;
  }
}

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let frame = 0;
let start: number | undefined;
let finished = false;
let windSent = false;
let hitSent = false;

function cue(progress: number) {
  const effect = props.effect;
  if (!props.fullscreen || !("effect" in effect) || hitSent) return;
  const slap = effect.effect === "slap";
  if (slap && !windSent && progress >= .26 && progress < .52) {
    windSent = true;
    emit("cue", "wind");
  }
  const impact = slap ? .52 : effect.effect === "bomb" ? bombImpact : 0;
  if (progress >= impact) {
    hitSent = true;
    emit("cue", "hit");
  }
}

function finish() {
  if (finished) return;
  finished = true;
  emit("finished");
}

function redraw() {
  cancelAnimationFrame(frame);
  const surface = canvas.value;
  const ctx = surface?.getContext("2d");
  if (!surface || !ctx) return finish();
  const width = surface.clientWidth, height = surface.clientHeight;
  if (!width || !height) {
    if (props.still || reduced.matches) finish();
    return;
  }
  // Limit high-DPI desktop buffers to ~16 MiB per canvas.
  const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)));
  const pixelWidth = Math.floor(width * ratio), pixelHeight = Math.floor(height * ratio);
  if (surface.width !== pixelWidth) surface.width = pixelWidth;
  if (surface.height !== pixelHeight) surface.height = pixelHeight;
  const scale = Math.min(width / 240, height / 112);
  start ??= performance.now();
  const origin = start;
  const render = (now: number) => {
    const { duration, draw } = animation.value;
    const elapsed = Math.max(0, (now - origin) / 1000);
    const time = props.editing ? elapsed % duration : elapsed;
    const still = finished || props.still || reduced.matches || time >= duration;
    if (!still) cue(time / duration);
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
    if (!props.fullscreen || !still) {
      ctx.save();
      ctx.translate(pixelWidth / 2, pixelHeight / 2);
      ctx.scale(ratio * scale, ratio * scale);
      const progress = still ? .5 : time / duration;
      ctx.save();
      if (letters.value) ctx.globalAlpha = .48;
      draw(ctx, time, still, width / scale, height / scale);
      ctx.restore();
      letters.value?.(ctx, progress, width / scale, height / scale);
      ctx.restore();
    }
    if (enhanced.value && !still) illuminate(surface);
    else if (halo.value) halo.value.hidden = true;
    if (still) finish();
    else frame = requestAnimationFrame(render);
  };
  render(performance.now());
}

const resize = new ResizeObserver(redraw);
watch(() => props.still, redraw);
watch(() => props.effect, () => {
  if (!props.editing) return;
  // Show the assembled lettering while typing instead of replaying the intro.
  start = performance.now() - animation.value.duration * 500;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(redraw);
});
onMounted(() => {
  reduced.addEventListener("change", redraw);
  if (canvas.value) resize.observe(canvas.value);
});
onBeforeUnmount(() => {
  reduced.removeEventListener("change", redraw);
  resize.disconnect();
  bloom?.dispose();
  cancelAnimationFrame(frame);
});
</script>

<template>
  <canvas ref="canvas" aria-hidden="true" class="reminder-effect"
    :style="fallback && tuning.glow && !reduced.matches ? { filter: 'drop-shadow(0 0 ' + tuning.glow / 15 + 'px ' + ink + '80)' } : undefined"></canvas>
  <canvas v-if="enhanced" ref="halo" aria-hidden="true" class="halo" hidden></canvas>
</template>

<style scoped>
.reminder-effect { display: block; width: 100%; height: 100%; pointer-events: none; }
.halo { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; mix-blend-mode: screen; }
</style>
