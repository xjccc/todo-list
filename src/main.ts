import { createApp, type Component } from "vue";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App.vue";
import QuickEntry from "./QuickEntry.vue";
import EffectWindow from "./EffectWindow.vue";
import ReminderWindow from "./ReminderWindow.vue";

const label = isTauri() ? getCurrentWindow().label : "main";
const windows = new Map<string, Component>([
  ["main", App], ["quick-entry", QuickEntry], ["reminder", ReminderWindow], ["effect", EffectWindow],
]);
createApp(windows.get(label) ?? App).mount("#app");
