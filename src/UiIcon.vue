<script setup lang="ts">
const props = withDefaults(defineProps<{
  name: "plus" | "calendar" | "chevron-down" | "chevron-left" | "chevron-right" | "ellipsis" | "pin" | "snap" | "compact" | "expand" | "check" | "x" | "settings" | "arrow-up" | "arrow-down" | "keyboard" | "trash";
  size?: number;
}>(), { size: 18 });

const paths: Record<typeof props.name, string> = {
  plus: "M12 5v14M5 12h14",
  calendar: "M7 3v4m10-4v4M4 10h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 14h.01m4 0h.01m4 0h.01M8 17h.01m4 0h.01m4 0h.01",
  "chevron-down": "m6 9 6 6 6-6",
  "chevron-left": "m15 6-6 6 6 6",
  "chevron-right": "m9 6 6 6-6 6",
  ellipsis: "M5 12h.01m7 0h.01m7 0h.01",
  pin: "m16 3 5 5-4 2-3 5-2 1-4-4 1-2 5-3zM10 14l-6 6",
  snap: "M4 4h16v16H4zM12 12l5 5m-5 0h5v-5",
  compact: "M4 4l6 6M5 10h5V5m10 15-6-6m0 5v-5h5",
  expand: "M10 10 4 4m0 5V4h5m5 10 6 6m-5 0h5v-5",
  check: "m5 12 4 4L19 6",
  x: "m6 6 12 12M18 6 6 18",
  settings: "M4 7h16M4 17h16M8 4v6m8 4v6",
  "arrow-up": "m6 14 6-6 6 6",
  "arrow-down": "m6 10 6 6 6-6",
  keyboard: "M4 6h16v12H4zM7 10h.01m3 0h.01m4 0h.01m3 0h.01M8 14h8",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13m-8 4v5m4-5v5",
};
</script>

<template>
  <svg aria-hidden="true" :width="size" :height="size" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" :stroke-width="name === 'ellipsis' ? 3 : 1.7" stroke-linecap="round" stroke-linejoin="round"
    class="ui-icon" focusable="false"><path :d="paths[name]" /></svg>
</template>

<style scoped>
.ui-icon { flex: 0 0 auto; display: inline-block; vertical-align: middle; }
</style>
