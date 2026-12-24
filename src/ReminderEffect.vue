<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { builtInFrames } from "./builtinEffects";
import { parseLayers, type ReminderEffect } from "./reminderEffect";

const props = defineProps<{ effect: ReminderEffect; fullscreen?: boolean; still?: boolean }>();
const emit = defineEmits<{ finished: []; cue: [kind: "wind" | "hit"] }>();
const canvas = ref<HTMLCanvasElement>();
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

// Each replay mounts a new instance. Resize only changes the drawing buffer,
// preserving particle paths and elapsed time through monitor / DPI transitions.
const effect = props.effect;
const animation = "html" in effect ? customFrames(effect.html) : builtInFrames(effect, !!props.fullscreen);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let frame = 0;
let start: number | undefined;
let finished = false;
let windSent = false;
let hitSent = false;

function cue(progress: number) {
  if (!props.fullscreen || !("effect" in effect) || hitSent) return;
  const slap = effect.effect === "slap";
  if (slap && !windSent && progress >= .26 && progress < .52) {
    windSent = true;
    emit("cue", "wind");
  }
  const impact = slap ? .52 : effect.effect === "bomb" ? .34 : 0;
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
    const time = Math.max(0, (now - origin) / 1000);
    const still = finished || props.still || reduced.matches || time >= animation.duration;
    if (!still) cue(time / animation.duration);
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
    if (!props.fullscreen || !still) {
      ctx.save();
      ctx.translate(pixelWidth / 2, pixelHeight / 2);
      ctx.scale(ratio * scale, ratio * scale);
      animation.draw(ctx, time, still, width / scale, height / scale);
      ctx.restore();
    }
    if (still) finish();
    else frame = requestAnimationFrame(render);
  };
  render(performance.now());
}

const resize = new ResizeObserver(redraw);
watch(() => props.still, redraw);
onMounted(() => {
  reduced.addEventListener("change", redraw);
  if (canvas.value) resize.observe(canvas.value);
});
onBeforeUnmount(() => {
  reduced.removeEventListener("change", redraw);
  resize.disconnect();
  cancelAnimationFrame(frame);
});
</script>

<template>
  <canvas ref="canvas" aria-hidden="true" class="reminder-effect"></canvas>
</template>

<style scoped>
.reminder-effect { display: block; width: 100%; height: 100%; pointer-events: none; }
</style>
