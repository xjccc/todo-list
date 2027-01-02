import vue from "@vitejs/plugin-vue";
import { defineConfig, loadEnv } from "vite";

// Only embed a validated run number and short revision in branch test builds.
const ci = loadEnv("production", ".", ["GITHUB_EVENT_NAME", "GITHUB_WORKFLOW", "GITHUB_REF", "GITHUB_SHA", "GITHUB_RUN_NUMBER"]);
const internal = ci.GITHUB_EVENT_NAME === "workflow_dispatch" && ci.GITHUB_WORKFLOW === "Desktop CI"
  && ci.GITHUB_REF?.startsWith("refs/heads/") && ci.GITHUB_REF !== "refs/heads/main"
  && /^\d{1,10}$/.test(ci.GITHUB_RUN_NUMBER) && /^[a-f0-9]{40}$/.test(ci.GITHUB_SHA);
const build = internal ? `内测 #${ci.GITHUB_RUN_NUMBER} · ${ci.GITHUB_SHA.slice(0, 7)}` : "";

export default defineConfig({
  define: { "import.meta.env.VITE_TEST_BUILD": JSON.stringify(build) },
  plugins: [vue()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});
