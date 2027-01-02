<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, onUpdated, ref } from "vue";

const props = defineProps<{ anchor: HTMLElement; label: string; width?: number; centered?: boolean; alignEnd?: boolean }>();
const emit = defineEmits<{ dismiss: [restoreFocus: boolean] }>();
const panel = ref<HTMLElement>();
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;

function position() {
  const el = panel.value;
  if (!el || !props.anchor.isConnected) return;
  if (props.centered) {
    el.style.left = (window.innerWidth - el.offsetWidth) / 2 + "px";
    el.style.top = (window.innerHeight - el.offsetHeight) / 2 + "px";
    el.dataset.arrow = "";
    return;
  }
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
  const right = anchor.right + (props.alignEnd ? 0 : 10);
  const left = Math.max(margin, Math.min(right - width, window.innerWidth - width - margin));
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
  border: 1px solid var(--outline); border-radius: 18px;
  box-shadow: var(--shadow);
}
@supports (backdrop-filter: blur(1px)) {
  :where(.todo[data-surface="system"]:not([data-material="opaque"])) .anchored-popover {
    /* Preserve legibility when the WebView compositor omits backdrop blur. */
    background:
      linear-gradient(155deg, light-dark(#ffffff60, #ffffff0e), transparent 40%, transparent 75%, light-dark(#dedede4d, #ffffff08)),
      light-dark(rgb(250 253 255 / .992), rgb(27 39 56 / .992));
    border-color: light-dark(#ffffffdf, #ffffff42);
    backdrop-filter: blur(22px) saturate(145%);
    box-shadow: inset 0 1px 1px rgb(255 255 255 / .18), 0 9px 24px rgb(0 0 0 / .22), 0 2px 5px rgb(0 0 0 / .1);
  }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
  .anchored-popover { background: var(--surface); backdrop-filter: none; box-shadow: var(--shadow); }
}
@media (prefers-reduced-motion: no-preference) {
  .anchored-popover {
    transform-origin: var(--arrow-x, 50%) center;
    transition: transform 140ms cubic-bezier(.2,.8,.25,1), opacity 100ms ease-out;
  }
  .anchored-popover[data-arrow="top"] { transform-origin: var(--arrow-x) top; }
  .anchored-popover[data-arrow="bottom"] { transform-origin: var(--arrow-x) bottom; }
  @starting-style {
    .anchored-popover { transform: scale(.975); opacity: .65; }
  }
}
.anchored-popover:focus { outline: none; }
.anchored-popover:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.popover-body {
  max-height: calc(100vh - 18px - var(--title-inset, 0px)); overflow-y: auto; overscroll-behavior: contain;
  scrollbar-width: thin; padding: 9px; border-radius: inherit;
}
.anchored-popover[data-arrow="top"]::before,
.anchored-popover[data-arrow="bottom"]::before {
  content: ""; position: absolute; left: var(--arrow-x); width: 13px; height: 13px;
  background: var(--surface); border-left: inherit; border-top: inherit;
  border-top-left-radius: 3px; clip-path: polygon(0 0, 100% 0, 100% 12%, 12% 100%, 0 100%); pointer-events: none;
}
.anchored-popover[data-arrow="top"]::before { top: -1px; transform: translate(-50%, -50%) rotate(45deg); }
.anchored-popover[data-arrow="bottom"]::before { bottom: -1px; transform: translate(-50%, 50%) rotate(225deg); }
.todo[data-platform="windows"] .anchored-popover { border-radius: 14px; }
@media (prefers-contrast: more) {
  .anchored-popover { border-color: var(--control-border); }
}
</style>
