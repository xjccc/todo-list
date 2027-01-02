import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";

// This is the desktop UI with synthetic IPC. No real browser settings, extension
// installation, website permissions or external navigation are involved.
function installFixture(platform) {
  Object.defineProperty(navigator, "platform", { value: platform });
  const state = window.extensionFixture = {
    calls: [], copies: [], profileReads: 0, saves: 0,
    status: {
      version: "1.2.0",
      browsers: ["qq", "edge", "chrome"].map(browser => ({
        browser, installed: browser !== "edge", prepared: false, recoveryFailed: false, installPath: null, connectedVersion: null,
      })),
    },
  };
  Object.defineProperty(navigator, "clipboard", {value:{
    async writeText(value) {
      state.copies.push(value);
      if (state.rejectCopy) throw Error("permission denied");
    },
  }});
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  api.invoke = async (cmd, args) => {
    if (cmd.startsWith("browser_extension_")) state.calls.push([cmd, args]);
    switch (cmd) {
      case "read_smart_prefs": return {ready:false,profileRevision:0};
      case "automation_plugins": return {desktop:true,session:false,feishu:false};
      case "automation_list": return {rules:[], runs:[], links:[]};
      case "read_paste_worklog": return {enabled:false,revision:0};
      case "integration_profile":
        state.profileReads++;
        return {organizationId:"",hasToken:false,hasWecom:false,hasWebhook:false,revision:"rev"};
      case "integration_save": state.saves++; return;
      case "browser_extension_status": {
        const reply = structuredClone(state.status);
        if (state.holdStatus) {
          state.holdStatus = false;
          await new Promise(resolve => state.reply = resolve);
        }
        return reply;
      }
      case "browser_extension_prepare": {
        const browser = state.status.browsers.find(row => row.browser === args.browser);
        browser.prepared = true;
        browser.recoveryFailed = false;
        browser.preparedVersion = state.status.version;
        const path = "/synthetic/" + "a".repeat(70) + "/" + browser.browser + "/TodoList" + (browser.browser === "qq" ? ".crx" : browser.browser === "chrome" ? ".zip" : "");
        browser.installPath = platform === "MacIntel" ? path : "C:" + path.replaceAll("/", "\\");
        return browser.installPath;
      }
      case "browser_extension_open":
        if (state.openFailed) throw args.target === "manager" ? "未能打开浏览器" : "无法定位文件";
        return;
      case "browser_extension_disconnect":
        Object.assign(state.status.browsers.find(row => row.browser === args.browser),
          {prepared:false, recoveryFailed:false, installPath:null, connectedVersion:null});
        return;
      default: return invoke(cmd, args);
    }
  };
}

const server = await createServer({cacheDir:"node_modules/.vite-extension",
  server:{host:"127.0.0.1",port:0,strictPort:false,hmr:false},logLevel:"error"});
let browser;
async function exercise(platform, width, height, colorScheme) {
  const page = await browser.newPage({viewport:{width,height}, colorScheme});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.clock.install();
  const material = platform === "MacIntel" ? "liquidGlass" : "mica";
  await page.addInitScript({content:`
    (${installDesktopFixture.toString()})({tasks:[], material:"${material}"});
    (${installFixture.toString()})("${platform}");
  `});
  const button = name => page.getByRole("button", {name,exact:true});
  const modal = page.locator("dialog.actions-center");
  const calls = () => page.evaluate(() => window.extensionFixture.calls);
  const fits = async name => {
    assert.ok(await modal.evaluate(el => [el, ...el.querySelectorAll(".panel-scroll, .extension")].every(node =>
      node.scrollWidth <= node.clientWidth && el.getBoundingClientRect().bottom <= innerHeight)), name);
    if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS + "/extension-" + name + "-" + width + ".png"});
  };
  try {
    await page.goto(server.resolvedUrls.local[0]);
    for (const label of ["更多设置", "执行中心", "连接"]) await button(label).click();
    if (platform === "Win32") await modal.getByLabel("云效中心版组织 ID").fill("draft");
    assert.deepEqual(await calls(), []);
    await page.locator(".extension .heading:enabled").waitFor();
    await fits("collapsed");
    await button("浏览器扩展").click();
    await button("去安装").waitFor();
    assert.equal(await button("Chrome").getAttribute("aria-pressed"), "true");
    await modal.getByText(/文件含本机连接信息/).waitFor();
    await modal.getByText(/输入 \/浏览器/).waitFor();
    await modal.getByText(/始终读取/).waitFor();
    await fits("start");
    await button("去安装").dblclick();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await modal.getByText("chrome://extensions/", {exact:true}).waitFor();
    assert.deepEqual((await calls()).filter(([cmd]) => cmd !== "browser_extension_status"),
      [["browser_extension_prepare", {browser:"chrome"}],
       ["browser_extension_open", {browser:"chrome",target:"manager"}],
       ["browser_extension_open", {browser:"chrome",target:"files"}]]);
    await fits("chrome");
    assert.deepEqual(await page.evaluate(() => window.extensionFixture.copies), []);
    await button("复制管理地址").click();
    await modal.getByText(/已复制，请粘贴/).waitFor();
    await button("浏览器扩展").click();
    await button("浏览器扩展").click();
    await modal.locator(".path").filter({hasText:/TodoList\.zip$/}).waitFor();
    await modal.getByText(/拖入 TodoList\.zip/).waitFor();
    await button("定位安装包").click();
    await page.evaluate(() => window.extensionFixture.openFailed=true);
    await button("打开浏览器").click();
    await modal.getByText("未能打开浏览器").waitFor();
    assert.deepEqual((await calls()).filter(([cmd]) => cmd === "browser_extension_open").map(([,args]) => args),
      [{browser:"chrome",target:"manager"}, {browser:"chrome",target:"files"},
       {browser:"chrome",target:"files"}, {browser:"chrome",target:"manager"}]);
    await button("Edge").click();
    await modal.getByText(/未在常用位置找到/).waitFor();
    await modal.getByText(/当前仅支持手动预填/).waitFor();
    assert.equal(await modal.getByText(/始终读取/).count(), 0);
    await page.evaluate(() => window.extensionFixture.rejectCopy=true);
    await button("复制管理地址").click();
    await modal.getByText(/请选中上方地址手动复制/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.extensionFixture.copies), ["chrome://extensions/", "edge://extensions/"]);
    await button("去安装").click();
    await modal.getByText("edge://extensions/", {exact:true}).waitFor();
    assert.equal(await button("打开浏览器").count(), 0);
    assert.deepEqual((await calls()).filter(([,args]) => args?.browser === "edge"),
      [["browser_extension_prepare", {browser:"edge"}], ["browser_extension_open", {browser:"edge",target:"files"}]]);
    await button("QQ 浏览器").click();
    await button("去安装").click();
    await button("定位安装包").waitFor();
    await modal.locator(".path").filter({hasText:/TodoList\.crx$/}).waitFor();
    assert.equal(await button("复制管理地址").count(), 0);
    await modal.getByText("未能打开浏览器 无法定位文件").waitFor();
    assert.deepEqual((await calls()).filter(([,args]) => args?.browser === "qq"),
      [["browser_extension_prepare", {browser:"qq"}], ["browser_extension_open", {browser:"qq",target:"manager"}],
       ["browser_extension_open", {browser:"qq",target:"files"}]]);
    await page.evaluate(() => window.extensionFixture.openFailed=false);
    await button("定位安装包").click();
    await modal.getByText("未能打开浏览器 无法定位文件").waitFor({state:"hidden"});
    await fits("qq");
    await page.evaluate(() => Object.assign(window.extensionFixture.status.browsers[0], {recoveryFailed:true, installPath:null}));
    await page.clock.fastForward(5500);
    await modal.getByText("恢复失败", {exact:true}).waitFor();
    assert.equal(await modal.getByText("本机未配对", {exact:true}).count(), 0);
    assert.equal(await button("断开连接").isEnabled(), true);
    await fits("recovery");
    await button("重新准备").click();
    await modal.getByText("等待连接", {exact:true}).waitFor();
    await page.evaluate(() => window.extensionFixture.status.browsers[0].connectedVersion="1.2.0");
    await page.clock.fastForward(5500);
    await modal.getByText("最近在线 · 1.2.0").scrollIntoViewIfNeeded();
    await modal.getByText(/无法确认网页登录或授权/).waitFor();
    await fits("online");
    await page.evaluate(() => window.extensionFixture.status.browsers[2].profileMismatch=true);
    await page.clock.fastForward(5500);
    await button("Chrome").click();
    await modal.getByText(/已忽略另一个 Chrome 用户配置/).waitFor();
    const updateChrome = async change => {
      await page.evaluate(change => Object.assign(window.extensionFixture.status.browsers[2], change), change);
      await page.clock.fastForward(5500);
    };
    await updateChrome({preparedVersion:"1.10.0",profileMismatch:false});
    await modal.getByText(/请先更新待办清单/).waitFor();
    assert.ok(await button("准备更新").isDisabled());
    await updateChrome({preparedVersion:"1.1.0",updatingBlocked:true});
    await modal.getByText(/任务尚未结束/).waitFor();
    assert.ok(await button("准备更新").isDisabled());
    await updateChrome({updatingBlocked:false});
    const start = (await calls()).length;
    await button("准备更新").click();
    await modal.getByText(/等待浏览器回报新版本/).waitFor();
    assert.deepEqual((await calls()).slice(start).filter(([cmd])=>cmd!=="browser_extension_status"),
      [["browser_extension_prepare", {browser:"chrome"}]]);
    await updateChrome({connectedVersion:"1.1.0"});
    await modal.getByText(/等待浏览器回报新版本/).waitFor();
    await fits("update");
    await updateChrome({connectedVersion:"1.2.0"});
    await modal.getByText(/已确认 Chrome 扩展更新至 1.2.0/).waitFor();
    await button("QQ 浏览器").click();
    await page.evaluate(() => window.extensionFixture.status.browsers[0].connectedVersion="1.0.0");
    await page.clock.fastForward(5500);
    await modal.getByText(/内置版本 1.2.0/).waitFor();
    await page.evaluate(() => window.extensionFixture.holdStatus=true);
    await page.clock.fastForward(5500);
    await page.waitForFunction(() => !!window.extensionFixture.reply);
    await button("断开连接").click();
    await modal.getByText(/还需在浏览器中停用或移除/).waitFor();
    assert.equal(await button("确认断开").isDisabled(), true);
    await page.clock.fastForward(650);
    await button("确认断开").click();
    await modal.getByText(/本机连接已断开/).waitFor();
    await page.evaluate(() => window.extensionFixture.reply());
    await button("去安装").waitFor();
    assert.equal(await modal.getByText(/最近在线 · /).count(), 0);
    await page.evaluate(() => window.extensionFixture.status.browsers[0].connectedVersion="fake");
    await page.clock.fastForward(5500);
    await button("重新检测").waitFor();
    await page.evaluate(() => window.extensionFixture.status.browsers[0].connectedVersion=null);
    await button("重新检测").click();
    await button("浏览器扩展").click();
    const before = await calls();
    await page.clock.fastForward(10000);
    assert.deepEqual(await calls(), before);
    assert.equal(await page.evaluate(() => window.extensionFixture.saves), 0);
    if (platform === "MacIntel") assert.equal(await page.evaluate(() => window.extensionFixture.profileReads), 0);
    else assert.equal(await modal.getByLabel("云效中心版组织 ID").inputValue(), "draft");
    assert.deepEqual(errors, []);
    console.log("PASS: browser extension install UI, connection status and stale receipts", platform, width, height);
  } catch (error) {
    console.error(errors, await modal.allInnerTexts());
    throw error;
  } finally { await page.close(); }
}

try {
  await server.listen();
  browser = await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE || undefined});
  await exercise("MacIntel", 440, 680, "light");
  await exercise("Win32", 320, 340, "dark");
} finally {
  await browser?.close();
  await server.close();
}
