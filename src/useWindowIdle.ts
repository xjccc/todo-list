import { computed, onBeforeUnmount, ref, watch, type ComputedRef } from "vue";
import { desktop } from "./desktop";
import type { DisplayPreferences } from "./preferences";

export function useWindowIdle(display: () => DisplayPreferences, blocked: ComputedRef<boolean>, report: (message: string) => void) {
  const collapsed = ref(false);
  const restoreFailed = ref(false);
  const idle = ref(false);
  const opacity = computed(() => idle.value ? display().idleOpacity / 100 : 1);
  let timer: number | undefined;
  let folding: Promise<boolean> | undefined;
  let expanding: Promise<boolean> | undefined;
  let cancelled = false;
  let outside = false;

  function cancel() {
    window.clearTimeout(timer);
    cancelled = true;
    idle.value = false;
  }
  function protectedNow() {
    return blocked.value || !!document.querySelector("dialog[open], .anchored-popover");
  }
  async function restore() {
    try {
      if (await desktop.collapseWindow(false)) {
        restoreFailed.value = true;
        return false;
      }
      collapsed.value = restoreFailed.value = false;
      return true;
    } catch {
      restoreFailed.value = true;
      return false;
    } finally {
      expanding = undefined;
      if (outside && !restoreFailed.value) scheduleIdle();
    }
  }
  async function expand() {
    cancel();
    if (folding) return folding;
    if (!collapsed.value && !restoreFailed.value) return true;
    return expanding ??= restore();
  }
  async function fold() {
    try {
      const folded = await desktop.collapseWindow(true);
      // A late resize must be undone without unmounting an active editor.
      if (folded && (cancelled || protectedNow())) return await restore();
      collapsed.value = folded;
      return !folded;
    } catch (error) {
      cancel();
      report(String(error));
      return false;
    } finally {
      folding = undefined;
    }
  }
  function scheduleIdle() {
    window.clearTimeout(timer);
    const { autoHide, hideDelay, idleOpacity } = display();
    if ((!autoHide && idleOpacity === 100) || protectedNow()) return;
    timer = window.setTimeout(() => {
      if (!outside || protectedNow() || document.hidden || folding || expanding) return;
      idle.value = true;
      if (!display().autoHide) return;
      cancelled = false;
      folding = fold();
    }, hideDelay);
  }
  function leave(event: PointerEvent) {
    window.clearTimeout(timer);
    outside = !event.buttons && event.pointerType !== "touch";
    if (!outside || collapsed.value || restoreFailed.value || folding || expanding) return;
    scheduleIdle();
  }
  function enter() {
    outside = false;
    cancel();
    if (collapsed.value && display().hoverExpand && !restoreFailed.value) timer = window.setTimeout(expand, 300);
  }
  watch(blocked, value => {
    if (value) void expand();
    else if (outside && !collapsed.value && !restoreFailed.value) scheduleIdle();
  }, { flush: "post" });
  onBeforeUnmount(() => { outside = false; cancel(); });
  return { collapsed, restoreFailed, opacity, enter, leave, expand, cancel };
}
