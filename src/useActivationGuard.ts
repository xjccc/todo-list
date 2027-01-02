import { onBeforeUnmount, ref } from "vue";

// Two independent clicks at the same position can both have detail === 1.
export function useActivationGuard() {
  const locked = ref(false);
  let timer: number | undefined;
  function guard() {
    window.clearTimeout(timer);
    locked.value = true;
    timer = window.setTimeout(() => { locked.value = false; }, 600);
  }
  onBeforeUnmount(() => window.clearTimeout(timer));
  return { locked, guard };
}
