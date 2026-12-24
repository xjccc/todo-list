import { onBeforeUnmount, ref } from "vue";

export function useScrollActivity() {
  const scrolling = ref(false);
  let timer: number | undefined;

  function onScroll() {
    scrolling.value = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { scrolling.value = false; }, 650);
  }

  onBeforeUnmount(() => window.clearTimeout(timer));
  return { scrolling, onScroll };
}
