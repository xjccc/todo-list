// One-off diagnostic for the WebView2 startup race in the unmodified published installers.
// An ephemeral test-only WebView2 profile on a clean, credential-free Windows runner.
// Only release the official startup wait after all four webviews have been created.
// Never issue app commands, read page content or start/restart Todo List here.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const folder = process.env.WEBVIEW2_USER_DATA_FOLDER;
const file = join(folder, "EBWebView", "DevToolsActivePort");
const resumed = new Set();
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.env.RUNNER_OS !== "Windows") process.exit(1);
async function resume(url) {
  const ws = new WebSocket(url);
  try {
    await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({id:1,method:"Runtime.runIfWaitingForDebugger"}));
      ws.onmessage = event => {const r = JSON.parse(event.data); if(r.id === 1) r.error ? reject() : resolve()};
      ws.onerror = reject;
      setTimeout(reject, 3000).unref();
    });
    resumed.add(url);
  } finally {ws.close()}
}
console.log("Diagnostic mode: synchronizing window creation with WebView2 first paint");
for (;;) {
  await sleep(300);
  if (!existsSync(file)) continue;
  try {
    const port = Number(readFileSync(file,"utf8").split("\n")[0]);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) continue;
    const endpoint = "127.0.0.1:" + port;
    const targets = await (await fetch("http://" + endpoint + "/json/list", {redirect:"error",signal:AbortSignal.timeout(1500)})).json();
    const pages = targets.filter(t => t.type === "page" && /^ws:\/\/127\.0\.0\.1:[0-9]+\/devtools\/page\/[A-F0-9]+$/i.test(t.webSocketDebuggerUrl) && new URL(t.webSocketDebuggerUrl).host === endpoint);
    if (pages.length !== 4) continue;
    const waiting = pages.map(p => p.webSocketDebuggerUrl).filter(u => !resumed.has(u));
    if (!waiting.length) continue;
    await sleep(900);
    await Promise.all(waiting.map(resume));
    console.log("WebView2 diagnostic: resumed " + waiting.length + " test pages");
  } catch { /* The test client exits between launches. */ }
}
