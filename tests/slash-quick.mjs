import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { isSlashInput, parseSlashCommand } from "../src/slashCommands.ts";

const names = ["周报", "云效", "填表", "整理", "监控", "后台", "浏览器", "自定义"];
const workItem = "https://devops.aliyun.com/projex/project/demo/bug/BMS-123";
for (const name of names) {
  assert.deepEqual(parseSlashCommand("/" + name), { name, argument: "" });
  assert.deepEqual(parseSlashCommand("／" + name + "   a  b "), { name, argument: "a  b" });
}
for (const text of ["2027/01/02", "/usr/bin", "/周报/第一周", "//example.org", "写 /周报", "/不存在", workItem]) {
  assert.equal(isSlashInput(text), false);
  assert.equal(parseSlashCommand(text), undefined);
}
assert.equal(isSlashInput("/整"), true);
assert.equal(parseSlashCommand("/整"), undefined);

function installQuick(platform) {
  Object.defineProperty(navigator, "platform", {value:platform});
  window.isTauri = true;
  const state = window.quick = { calls: [], next: 0 };
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow:{label:"quick-entry"},currentWebview:{label:"quick-entry"}},
    transformCallback: () => ++state.next,
    invoke: async (command, args) => {
      switch (command) {
        case "plugin:event|listen": return args.handler;
        case "plugin:event|unlisten":
        case "quick_listen_links": return;
        case "quick_entry_appearance": return {material:"opaque", theme:"system", surface:"system"};
        case "quick_entry_expand": state.height = args.contentHeight; return;
        case "read_smart_prefs": return {ready:true,mode:"ai",autoSend:true,revision:1,profileRevision:1};
        case "quick_entry_search": state.calls.push([command,args]); return [];
        case "hide_quick_entry":
          state.calls.push([command, args]);
          if (state.reject) throw "请先处理主窗口中的草稿";
          if (state.hold) await new Promise(resolve => state.release = resolve);
          return;
        default:
          state.calls.push([command,args]);
          throw Error("Unexpected IPC " + command);
      }
    },
  };
}

const server = await createServer({cacheDir:"node_modules/.vite-slash-quick",
  server:{host:"127.0.0.1",port:0,strictPort:false,hmr:false},logLevel:"error"});
let browser;
async function exercise(platform, width, colorScheme) {
  const page = await browser.newPage({viewport:{width,height:366}, colorScheme, permissions:["clipboard-write"]});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const field = page.locator("#quick-title");
  const choices = page.getByRole("listbox", { name:"指令推荐" });
  const calls = () => page.evaluate(() => window.quick.calls);
  const handoff = automationCommand => ["hide_quick_entry", {pendingReceipt:false, automationCommand}];
  try {
    await page.addInitScript(installQuick, platform);
    await page.goto(server.resolvedUrls.local[0]);
    await field.fill("/");
    await choices.waitFor();
    assert.equal(await choices.getByRole("option").count(), names.length);
    assert.equal(await field.getAttribute("aria-controls"), await choices.getAttribute("id"));
    await page.waitForFunction(() => window.quick.height > 300);
    await page.setViewportSize({width,height:await page.evaluate(() => window.quick.height)});
    assert.ok(await page.locator(".quick").evaluate(el =>
      el.scrollWidth <= innerWidth && el.scrollHeight <= innerHeight &&
      [...el.querySelectorAll("[role=option]")].every(item => item.getBoundingClientRect().bottom <= innerHeight)));
    if (process.env.TODO_SHOTS) await page.screenshot({path: process.env.TODO_SHOTS + "/quick-slash-" + width + ".png"});
    await field.press("ArrowUp");
    const selected = choices.getByRole("option", {selected:true});
    assert.match(await selected.innerText(), /自定义/);
    assert.equal(await field.getAttribute("aria-activedescendant"), await selected.getAttribute("id"));
    await field.press("ArrowDown");
    assert.match(await selected.innerText(), /周报/);
    await field.dispatchEvent("compositionstart");
    await field.dispatchEvent("keydown", {key:"Enter", isComposing:true});
    await field.dispatchEvent("compositionend");
    await field.fill("");
    await page.evaluate(() => navigator.clipboard.writeText("/整理\n明天 9:00 核对进度"));
    await field.press("Control+v");
    assert.equal(await field.inputValue(), "/整理 明天 9:00 核对进度");
    await field.dispatchEvent("keydown", {key:"Enter",repeat:true});
    await page.waitForTimeout(950); // Includes the existing 800 ms automatic AI recognition delay.
    assert.deepEqual(await calls(), []);
    assert.equal(await choices.getByRole("option").count(), 1);
    await page.evaluate(() => window.quick.reject = true);
    await field.press("Enter");
    await page.getByText("请先处理主窗口中的草稿").waitFor();
    assert.equal(await field.inputValue(), "/整理 明天 9:00 核对进度");
    assert.deepEqual(await calls(), [handoff("/整理 明天 9:00 核对进度")]);
    await page.evaluate(() => Object.assign(window.quick, {reject:false, hold:true}));
    await field.fill("/云 ");
    await page.evaluate(value => navigator.clipboard.writeText(value), workItem);
    await field.press("Control+v");
    assert.equal(await field.inputValue(), "/云 " + workItem);
    await choices.getByRole("option", {name:/云效/}).click();
    await page.waitForFunction(() => window.quick.release);
    await field.press("Enter");
    await page.evaluate(() => window.quick.release());
    await choices.waitFor({state:"detached"});
    assert.equal(await field.inputValue(), "");
    assert.deepEqual(await calls(), [handoff("/整理 明天 9:00 核对进度"), handoff("/云效 " + workItem)]);
    await field.fill("/周报");
    await field.press("Escape");
    assert.equal(await field.inputValue(), "/周报");
    await choices.waitFor({state:"detached"});
    await page.waitForFunction(() => window.quick.calls.some(([command]) => command === "quick_entry_search"));
    assert.deepEqual((await calls()).slice(2), [["quick_entry_search", {query:"/周报"}]]);
    await page.evaluate(() => window.quick.hold = false);
    await field.fill("/浏览器 https://example.org/");
    await field.press("Enter");
    await page.waitForFunction(() => window.quick.calls.length >= 4);
    assert.deepEqual((await calls()).slice(3), [handoff("/浏览器 https://example.org/")]);
    assert.deepEqual(errors, []);
    console.log("PASS: quick slash commands, focus, draft handoff, no auto-submit", platform, width);
  } finally { await page.close(); }
}

try {
  await server.listen();
  browser = await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE || undefined});
  await exercise("MacIntel", 540, "light");
  await exercise("Win32", 320, "dark");
} finally {
  await browser?.close();
  await server.close();
}
