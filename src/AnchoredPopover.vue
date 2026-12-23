<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{ anchor: HTMLElement; label: string; width?: number }>();
const emit = defineEmits<{ dismiss: [restoreFocus: boolean] }>();
const panel = ref<HTMLElement>();
let resizeObserver: ResizeObserver | undefined;

function position() {
  const el = panel.value;
  if (!el || !props.anchor.isConnected) return;
  const anchor = props.anchor.getBoundingClientRect();
  const margin = 8;
  if (anchor.bottom < 0 || anchor.top > window.innerHeight) { emit("dismiss", false); return; }
  const gap = 5;
  const width = Math.min(props.width ?? 240, window.innerWidth - 2 * margin);
  const below = window.innerHeight - anchor.bottom - gap - margin;
  const above = anchor.top - gap - margin;
  // Use the entire viewport when the calendar will not fit on either side.
  // Clamping may overlap the anchor slightly, but keeps the quick actions visible.
  el.style.width = width + "px";
  el.style.maxHeight = Math.max(0, window.innerHeight - 2 * margin) + "px";
  const preferredTop = below >= el.offsetHeight || below >= above
    ? anchor.bottom + gap
    : anchor.top - gap - el.offsetHeight;
  const top = Math.min(preferredTop, window.innerHeight - margin - el.offsetHeight);
  el.style.left = Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin)) + "px";
  el.style.top = Math.max(margin, top) + "px";
}
function outside(event: PointerEvent) {
  if (event.target instanceof Node && !panel.value?.contains(event.target) &&
      !props.anchor.contains(event.target)) emit("dismiss", false);
}
function keydown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  emit("dismiss", true);
}
onMounted(async () => {
  await nextTick();
  if (!panel.value) return;
  position();
  resizeObserver = new ResizeObserver(position);
  if (panel.value) resizeObserver.observe(panel.value);
  document.addEventListener("pointerdown", outside);
  document.addEventListener("keydown", keydown, true);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  panel.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  document.removeEventListener("pointerdown", outside);
  document.removeEventListener("keydown", keydown, true);
  window.removeEventListener("resize", position);
  window.removeEventListener("scroll", position, true);
});
</script>

<template>
  <Teleport to=".todo">
    <section ref="panel" class="anchored-popover" role="dialog" :aria-label="label" tabindex="-1">
      <slot />
    </section>
  </Teleport>
</template>
<style scoped>
.anchored-popover {
  position: fixed; z-index: 40; overflow-y: auto; overscroll-behavior: contain;
  background: var(--surface); border: 1px solid var(--line); border-radius:18px;
  box-shadow:0 10px 30px rgb(0 0 0 / .15), 0 2px 5px rgb(0 0 0 / .05), inset 0 0 0 1px var(--edge);
  padding: 10px; outline: none; scrollbar-width: thin;
}
</style>
