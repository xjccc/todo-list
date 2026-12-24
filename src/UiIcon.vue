<script lang="ts">
const paths = {
  plus: "M12 5v14M5 12h14",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6.5V12l3.5 2",
  calendar: "M7 3v4m10-4v4M4 10h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 14h.01m4 0h.01m4 0h.01M8 17h.01m4 0h.01m4 0h.01",
  "chevron-down": "m6 9 6 6 6-6",
  "chevron-left": "m15 6-6 6 6 6",
  "chevron-right": "m9 6 6 6-6 6",
  ellipsis: "M5 12h.01m7 0h.01m7 0h.01",
  pin: "m15 3 6 6-1.5 1.5-2-.3-4 4 0 3-1.5 1.5-7-7L6.5 10h3l4-4-.3-1.5zM9 15l-6 6",
  snap: "M4 4h16v16H4zM12 12l5 5m-5 0h5v-5",
  compact: "M4 4l6 6M5 10h5V5m10 15-6-6m0 5v-5h5",
  expand: "M10 10 4 4m0 5V4h5m5 10 6 6m-5 0h5v-5",
  check: "m5 12 4 4L19 6",
  x: "m6 6 12 12M18 6 6 18",
  settings: "M14 3l.7 2.3 1.7.9 2.3-.5 1.9 3.3-1.5 1.8v2.3l1.5 1.8-1.9 3.3-2.3-.5-1.7 1-.7 2.3h-4l-.7-2.3-1.7-1-2.3.5-1.9-3.3 1.5-1.8v-2.3L3.4 9l1.9-3.3 2.3.5 1.7-.9L10 3zM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0",
  "arrow-up": "m6 14 6-6 6 6",
  "arrow-down": "m6 10 6 6 6-6",
  keyboard: "M4 6h16v12H4zM7 10h.01m3 0h.01m4 0h.01m3 0h.01M8 14h8",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13m-8 4v5m4-5v5",
  flag: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
  "circle-alert": "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7.5v5m0 3.5h.01",
  alert: "M10.3 4.4a2 2 0 0 1 3.4 0l8.1 13.8a2 2 0 0 1-1.7 2.9H3.9a2 2 0 0 1-1.7-2.9zM12 9v4.5m0 3h.01",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7.5h.01M11 11h1v5h1",
  box: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10",
  sparkles: "M9 5c1 5.6 2.4 7 8 8-5.6 1-7 2.4-8 8-1-5.6-2.4-7-8-8 5.6-1 7-2.4 8-8Zm9-3c.5 2.7 1.3 3.5 4 4-2.7.5-3.5 1.3-4 4-.5-2.7-1.3-3.5-4-4 2.7-.5 3.5-1.3 4-4Z",
  link: "M10 13a5 5 0 0 1 .8-6l3-3a4.6 4.6 0 1 1 6.5 6.5L18 13M14 11a5 5 0 0 1-.8 6l-3 3a4.6 4.6 0 0 1-6.5-6.5L6 11",
  layers: "m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5",
  tag: "M3 12 13 2h8v8L11 20.5a2 2 0 0 1-3 0l-5-5Q1.5 14 3 12ZM17.5 6a1 1 0 1 1-2 0 1 1 0 0 1 2 0",
  key: "M10.5 10a5.6 5.6 0 1 1 3.5 3.5L11 17H8v3H3v-4zM17 7h.01",
  lock: "M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 4v3",
  shield: "M12 2q4 3 9 3v6q0 7-9 11-9-4-9-11V5q5 0 9-3z",
  "shield-check": "M12 2q4 3 9 3v6q0 7-9 11-9-4-9-11V5q5 0 9-3zM8.5 12l2.5 2.5 5-5",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.3M3 12h.3M3 19h.3",
  bot: "M12 7V4m1.5-1.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M9 7h6a6 6 0 0 1 6 6v2a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5v-2a6 6 0 0 1 6-6ZM1 12v4m22-4v4M9 13v1m6-1v1",
  refresh: "M21 5v5h-5M3 19v-5h5M21 10a9 9 0 0 0-17-2M3 14a9 9 0 0 0 17 2",
  down: "M12 3v17m-7-7 7 7 7-7",
  download: "M12 2v13m-5-5 5 5 5-5M3 14v5q0 2 2 2h14q2 0 2-2v-5",
  upload: "M12 16V3m-5 5 5-5 5 5M3 14v5q0 2 2 2h14q2 0 2-2v-5",
  window: "M5 4h14q2 0 2 2v9h-6v5H5q-2 0-2-2V6q0-2 2-2ZM17 8h.1",
  tray: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 10h18M7 7h.1m3 0h.1m3 0h3.5",
  magnet: "M4 4h5v9a3 3 0 0 0 6 0V4h5v9a8 8 0 0 1-16 0zM4 8h5m6 0h5",
  scroll: "M3 6h12M3 18h12M3 12h18m-4-4 4 4-4 4",
  monitor: "M5 4h14q2 0 2 2v10H3V6q0-2 2-2ZM1 20h22",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4",
  moon: "M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z",
  power: "M12 2v10M7 5a9 9 0 1 0 10 0",
  undo: "M3 10a9 9 0 1 1 1 7M3 4v6h6",
  "check-square": "M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4ZM7.5 12l3 3 6-6",
};
</script>

<script setup lang="ts">
withDefaults(defineProps<{ name: keyof typeof paths; size?: number }>(), { size: 18 });
</script>

<template>
  <svg aria-hidden="true" :width="size" :height="size" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" :stroke-width="name === 'ellipsis' ? 3 : 1.7" stroke-linecap="round" stroke-linejoin="round"
    class="ui-icon" focusable="false"><path :d="paths[name]" /></svg>
</template>

<style scoped>
.ui-icon { flex: 0 0 auto; display: inline-block; vertical-align: middle; }
</style>
