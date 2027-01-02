import { createApp } from "vue";
import "../../src/theme.css";
import RepeatPreview from "./repeat-preview.vue";

const theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
createApp(RepeatPreview, { theme }).mount("#app");
