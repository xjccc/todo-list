import { createApp } from "vue";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App.vue";
import QuickEntry from "./QuickEntry.vue";

const quick = isTauri() && getCurrentWindow().label === "quick-entry";
createApp(quick ? QuickEntry : App).mount("#app");
