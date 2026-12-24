<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, onUpdated, ref } from "vue";

const props = defineProps<{ anchor: HTMLElement; label: string; width?: number }>();
const emit = defineEmits<{ dismiss: [restoreFocus: boolean] }>();
const panel = ref<HTMLElement>();
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;

function position() {
  const el = panel.value;
  if (!el || !props.anchor.isConnected) return;
  const anchor = props.anchor.getBoundingClientRect();
  const margin = 8;
  const topMargin = margin + (parseFloat(getComputedStyle(el).getPropertyValue("--title-inset")) || 0);
  const gap = 10;
  const width = el.offsetWidth;
  const below = window.innerHeight - anchor.bottom - gap - margin;
  const above = anchor.top - gap - topMargin;
  // On small windows the calendar can only fit by overlapping the anchor.
  const height = el.offsetHeight;
  const placeBelow = below >= height || below >= above;
  const preferredTop = placeBelow ? anchor.bottom + gap : anchor.top - gap - height;
  const top = Math.max(topMargin, Math.min(preferredTop, window.innerHeight - margin - height));
  const left = Math.max(margin, Math.min(anchor.right + 10 - width, window.innerWidth - width - margin));
  const arrowX = Math.max(22, Math.min(anchor.left + anchor.width / 2 - left, width - 22));
  el.style.left = left + "px";
  el.style.top = top + "px";
  el.style.setProperty("--arrow-x", arrowX + "px");
  el.dataset.arrow = top >= anchor.bottom + 7 ? "top" : top + height <= anchor.top - 7 ? "bottom" : "";
}
function outside(event: Event) {
  if (event.target instanceof Node && !panel.value?.contains(event.target) &&
      !props.anchor.contains(event.target)) emit("dismiss", false);
}
function keydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  emit("dismiss", true);
}
onUpdated(position);
onMounted(async () => {
  await nextTick();
  if (!panel.value) return;
  position();
  resizeObserver = new ResizeObserver(position);
  resizeObserver.observe(panel.value);
  // A scrolled-off row can still lie inside the window behind the toolbar.
  visibilityObserver = new IntersectionObserver(([anchor]) => {
    if (!anchor.isIntersecting) emit("dismiss", false);
  });
  visibilityObserver.observe(props.anchor);
  document.addEventListener("pointerdown", outside);
  document.addEventListener("focusin", outside);
  document.addEventListener("keydown", keydown, true);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  const initial = panel.value.querySelector<HTMLElement>("[data-initial-focus]") ?? panel.value;
  initial.focus({ preventScroll: true });
  initial.scrollIntoView({ block: "nearest" });
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  visibilityObserver?.disconnect();
  document.removeEventListener("pointerdown", outside);
  document.removeEventListener("focusin", outside);
  document.removeEventListener("keydown", keydown, true);
  window.removeEventListener("resize", position);
  window.removeEventListener("scroll", position, true);
});
</script>

<template>
  <Teleport to=".todo">
    <section ref="panel" class="anchored-popover" role="dialog" :aria-label="label" tabindex="-1"
      :style="{ width: (width ?? 240) + 'px' }">
      <div class="popover-body"><slot /></div>
    </section>
  </Teleport>
</template>
<style scoped>
.anchored-popover {
  position: fixed; z-index: 40; max-width: calc(100vw - 16px); background: var(--surface);
  border: 1px solid var(--outline); border-radius: 16px;
  box-shadow: var(--shadow);
}
.anchored-popover:focus { outline: none; }
.anchored-popover:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.popover-body {
  max-height: calc(100vh - 18px - var(--title-inset, 0px)); overflow-y: auto; overscroll-behavior: contain;
  scrollbar-width: thin; padding: 9px; border-radius: inherit;
}
.anchored-popover[data-arrow="top"]::before,
.anchored-popover[data-arrow="bottom"]::before {
  content: ""; position: absolute; left: var(--arrow-x); width: 11px; height: 11px;
  background: inherit; border-left: inherit; border-top: inherit;
  border-top-left-radius: 2px; pointer-events: none;
}
.anchored-popover[data-arrow="top"]::before { top: -1px; transform: translate(-50%, -50%) rotate(45deg); }
.anchored-popover[data-arrow="bottom"]::before { bottom: -1px; transform: translate(-50%, 50%) rotate(225deg); }
.todo[data-platform="windows"] .anchored-popover { border-radius: 9px; }
@media (prefers-contrast: more) {
  .anchored-popover { border-color: var(--control-border); }
}
</style>
