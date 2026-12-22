import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";

const port = 1436;
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { stdio: "inherit" });
const base = `http://127.0.0.1:${port}`;
let browser;

// Simulates the IPC boundary only; storage durability is separately tested by
// the Rust SQLite tests, not this browser fixture.
function installDesktopFixture(data = []) {
  const seed = Array.isArray(data) ? data : data.tasks;
  const material = Array.isArray(data) ? "liquidGlass" : data.material;
  window.isTauri = true;
  const state = window.todoFixture = {
    tasks: seed, receipts: new Map(), calls: [], pin: false, material,
    failAfterCommit: false, rejectBackup: false, nextBackup: null, nextOrder: seed.length + 1,
  };
  window.__TAURI_INTERNALS__ = {
    invoke: async (command, args) => {
      switch (command) {
        case "window_material": return state.material;
        case "list_tasks": return structuredClone(state.tasks);
        case "read_pin": return state.pin;
        case "set_pin": return state.pin = args.pinned;
        case "pick_backup":
          if (state.rejectBackup) throw "备份格式无效";
          return structuredClone(state.nextBackup);
        case "export_backup": return true;
        case "list_snapshots": return [];
        case "mutate_tasks": {
          const { operationId, operation } = args;
          state.calls.push(structuredClone(args));
          if (!state.receipts.has(operationId)) {
            const task = state.tasks.find(({ id }) => id === operation.id);
            switch (operation.type) {
              case "create": state.tasks.push({ id: operation.id, title: operation.title, dueDate: operation.dueDate, completed: false, createdOrder: state.nextOrder++ }); break;
              case "rename": task.title = operation.title; break;
              case "reschedule": task.dueDate = operation.dueDate; break;
              case "complete": task.completed = operation.completed; break;
              case "delete": state.tasks = state.tasks.filter(({ id }) => id !== operation.id); break;
              case "undoDelete": state.tasks.push(structuredClone(operation.task)); break;
              case "restore": state.tasks = structuredClone(operation.backup.tasks); break;
              default: throw Error("unexpected operation");
            }
            state.tasks.sort((a,b) => a.createdOrder - b.createdOrder);
            state.receipts.set(operationId, true);
            if (state.failAfterCommit) {
              state.failAfterCommit = false;
              throw "模拟响应丢失";
            }
          }
          return structuredClone(state.tasks);
        }
        default: throw Error(`Unexpected IPC: ${command}`);
      }
    },
  };
}

async function ready() {
  for (let i = 0; i < 50; i++) {
    if (await fetch(base).then((response) => response.ok).catch(() => false)) return;
    await sleep(200);
  }
  throw Error("Vite did not become ready");
}

async function settled(page) {
  await page.getByText("本机保存 · 无需联网", { exact: true }).waitFor();
}

async function add(page, name) {
  const input = page.getByRole("textbox", { name: "添加待办", exact: true });
  await input.fill(name);
  await input.press("Enter");
  await settled(page);
  assert.equal(await input.inputValue(), "");
  assert.equal(await input.evaluate((node) => document.activeElement === node), true);
}

function contrastCheck(page, behind) {
  return page.locator(".todo").evaluate((node, behind) => {
    const rgba = (value) => value.match(/[\d.]+/g).map(Number);
    const mix = (foreground, background) => background.map((value, i) => value * (1 - (foreground[3] ?? 1)) + foreground[i] * (foreground[3] ?? 1));
    function background(element) {
      const layers = [];
      for (let current = element; current; current = current.parentElement) {
        layers.unshift(rgba(getComputedStyle(current).backgroundColor));
      }
      return layers.reduce((color, layer) => mix(layer, color), [behind, behind, behind]);
    }
    const luminance = (rgb) => rgb.slice(0, 3).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
    const contrast = (fg, bg) => {
      const a = luminance(fg), b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const results = {};
    for (const selector of ["h1", ".tabs .selected", ".tabs button:not(.selected)", ".new-task input", ".new-task .date-button", ".task-title", ".date-button.overdue", ".footer", ".completed-toggle"]) {
      const element = node.querySelector(selector);
      results[selector] = contrast(rgba(getComputedStyle(element, selector === ".new-task input" ? "::placeholder" : null).color), background(element));
    }
    const checkbox = node.querySelector(".task-check");
    return { text: results, checkbox: contrast(rgba(getComputedStyle(checkbox).borderTopColor), background(checkbox)) };
  }, behind);
}

async function run() {
  await ready();
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
  const page = await browser.newPage({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai" });
  await page.addInitScript(installDesktopFixture, []);
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.goto(base);
  await settled(page);
  await page.locator(".todo[data-material='liquidGlass']").waitFor();
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "不透明内容", exact: true }).click();
  await page.locator(".todo[data-material='opaque']").waitFor();
  assert.equal(await page.locator(".todo").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(244, 247, 250)");
  await page.reload();
  await settled(page);
  await page.locator(".todo[data-material='opaque']").waitFor();
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "使用系统材质", exact: true }).click();
  await page.locator(".todo[data-material='liquidGlass']").waitFor();
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length), 0);
  const input = page.getByRole("textbox", { name: "添加待办", exact: true });
  await input.fill("中文输入");
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", { key: "Enter", bubbles: true, isComposing: true, keyCode: 229 });
  await input.dispatchEvent("compositionend");
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length), 0);
  await input.press("Enter");
  await settled(page);
  await add(page, "第二条");
  await add(page, "第三条");
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 3);
  await page.getByRole("button", { name: "修改：第二条", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "修改任务标题" });
  await editor.fill("改好的标题");
  await editor.press("Enter");
  await settled(page);
  await page.getByRole("button", { name: "修改：改好的标题", exact: true }).click();
  await editor.fill("不保存");
  await editor.press("Escape");
  assert.equal(await page.getByRole("button", { name: "修改：改好的标题", exact: true }).count(), 1);
  const beforeCancel = await page.evaluate(() => window.todoFixture.calls.length);
  await page.getByRole("button", { name: "调整日期 中文输入：今天", exact: true }).click();
  await page.getByRole("button", { name: "选择日期", exact: true }).click();
  await page.getByLabel("指定日期").fill("2026-12-21");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length), beforeCancel);
  await page.getByRole("button", { name: "调整日期 中文输入：今天", exact: true }).click();
  await page.getByRole("button", { name: "选择日期", exact: true }).click();
  await page.getByLabel("指定日期").fill("2026-12-21");
  await page.getByRole("button", { name: "确定", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "今天 3", exact: true }).click();
  assert.match(await page.locator(".task-list .task-row").first().innerText(), /逾期 1 天/);
  await page.getByRole("button", { name: "调整日期 第三条：今天", exact: true }).click();
  await page.getByRole("button", { name: "明天", exact: true }).click();
  await settled(page);
  await page.getByText("已移至明天", { exact: true }).waitFor();
  await page.getByRole("button", { name: "今天 2", exact: true }).waitFor();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "今天 3", exact: true }).waitFor();
  await page.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await page.getByRole("checkbox", { name: "完成：改好的标题", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByRole("checkbox", { name: "完成：改好的标题", exact: true }).isChecked(), false);
  await page.getByRole("button", { name: "重试保存" }).click();
  await settled(page);
  await page.getByRole("button", { name: "已完成 1", exact: true }).click();
  await page.getByRole("checkbox", { name: "恢复：改好的标题", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "任务操作：改好的标题", exact: true }).click();
  await page.getByRole("button", { name: "删除任务", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 3);
  await page.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await input.fill("重试不可重复");
  await input.press("Enter");
  await page.getByRole("alert").waitFor();
  assert.equal(await input.inputValue(), "重试不可重复");
  await page.getByRole("button", { name: "重试保存" }).click();
  await settled(page);
  const retryEvidence = await page.evaluate(() => ({ count: window.todoFixture.tasks.filter(task => task.title === "重试不可重复").length, ids: window.todoFixture.calls.slice(-2).map(call => call.operationId) }));
  assert.equal(retryEvidence.count, 1);
  assert.equal(retryEvidence.ids[0], retryEvidence.ids[1]);
  await page.getByRole("button", { name: "置顶", exact: true }).click();
  await page.getByRole("button", { name: "已置顶", exact: true }).waitFor();
  await page.evaluate(() => { window.todoFixture.rejectBackup = true; });
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "从文件恢复" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 4);
  await page.getByRole("button", { name: "关闭", exact: true }).first().click();
  await page.evaluate(() => {
    window.todoFixture.rejectBackup = false;
    window.todoFixture.nextBackup = { version: 1, tasks: [{ id: "restore-id", title: "非常长的待办标题".repeat(10), dueDate: "2026-12-22", completed: false, createdOrder: 42 }] };
  });
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "从文件恢复" }).click();
  await page.getByText("恢复 1 条任务？", { exact: true }).waitFor();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 4);
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "从文件恢复" }).click();
  await page.getByRole("button", { name: "确认替换", exact: true }).click();
  await settled(page);
  await page.setViewportSize({ width: 320, height: 460 });
  const layout = await page.locator(".task-row").evaluate((row) => {
    const title = row.querySelector(".task-title").getBoundingClientRect();
    const date = row.querySelector(".date-button").getBoundingClientRect();
    const check = row.querySelector(".task-check").getBoundingClientRect();
    return { titleHeight: title.height, titleRight: title.right, dateLeft: date.left, dateRight: date.right, checkRight: check.right, titleLeft: title.left, rowRight: row.getBoundingClientRect().right };
  });
  assert.ok(layout.titleHeight > 40 && layout.titleRight <= layout.dateLeft && layout.dateRight <= layout.rowRight && layout.checkRight <= layout.titleLeft, JSON.stringify(layout));
  await page.clock.setFixedTime(new Date("2026-12-23T04:00:00Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("逾期 1 天", { exact: true }).waitFor();
  if (process.env.TODO_SCREENSHOT) await page.screenshot({ path: process.env.TODO_SCREENSHOT });
  await page.close();
  const midnightPage = await browser.newPage({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai" });
  await midnightPage.addInitScript(installDesktopFixture, []);
  await midnightPage.clock.setFixedTime(new Date("2026-12-22T15:59:00Z"));
  await midnightPage.goto(base);
  await settled(midnightPage);
  await add(midnightPage, "跨日旧任务");
  await midnightPage.getByRole("button", { name: "修改：跨日旧任务", exact: true }).click();
  await midnightPage.getByRole("textbox", { name: "修改任务标题" }).fill("失焦保存");
  await midnightPage.getByRole("heading", { name: "待办清单" }).click();
  await settled(midnightPage);
  await midnightPage.getByRole("button", { name: "修改：失焦保存", exact: true }).waitFor();
  await midnightPage.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await midnightPage.getByRole("button", { name: "修改：失焦保存", exact: true }).click();
  await midnightPage.getByRole("textbox", { name: "修改任务标题" }).fill("等待重试的改名");
  await midnightPage.getByRole("textbox", { name: "修改任务标题" }).press("Enter");
  await midnightPage.getByRole("alert").waitFor();
  await midnightPage.clock.setFixedTime(new Date("2026-12-22T16:01:00Z"));
  await midnightPage.evaluate(() => window.dispatchEvent(new Event("focus")));
  await midnightPage.getByRole("button", { name: "重试保存" }).click();
  await settled(midnightPage);
  await add(midnightPage, "跨日新任务");
  assert.equal(await midnightPage.evaluate(() => window.todoFixture.tasks.find(task => task.title === "跨日新任务").dueDate), "2026-12-23");
  await midnightPage.close();
  const countsPage = await browser.newPage({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai", colorScheme: "light" });
  const titles = ["确认周五会议", "整理电子资料", "阅读新文章", "提交差旅报销", "下班取快递", "计划周末活动", "挑选书架", "整理项目文件", "更新采购清单", "练习外语"];
  const ten = ["2026-12-22", null, "2026-12-25", "2026-12-21", "2026-12-22", "2026-12-25", null, "2026-12-23", "2026-12-25", null]
    .map((dueDate, index) => ({ id: `seed-${index}`, title: titles[index], dueDate, completed: false, createdOrder: index + 1 }));
  await countsPage.addInitScript(installDesktopFixture, ten);
  await countsPage.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await countsPage.goto(base);
  await settled(countsPage);
  await countsPage.getByRole("button", { name: "全部 10", exact: true }).waitFor();
  await countsPage.getByRole("button", { name: "今天 3", exact: true }).waitFor();
  assert.deepEqual(await countsPage.locator(".task-row").evaluateAll((rows) => rows.map((row) => row.dataset.taskId)), ["seed-3", "seed-0", "seed-4", "seed-7", "seed-2", "seed-5", "seed-8", "seed-1", "seed-6", "seed-9"]);
  await countsPage.getByRole("button", { name: "今天 3", exact: true }).click();
  assert.deepEqual(await countsPage.locator(".task-row").evaluateAll((rows) => rows.map((row) => row.dataset.taskId)), ["seed-3", "seed-0", "seed-4"]);
  const lightContrast = await contrastCheck(countsPage, 0);
  assert.ok(Object.values(lightContrast.text).every(value => value >= 4.5) && lightContrast.checkbox >= 3, JSON.stringify(lightContrast));
  if (process.env.TODO_SCREENSHOT) await countsPage.screenshot({ path: process.env.TODO_SCREENSHOT.replace(".png", "-counts.png") });
  await countsPage.emulateMedia({ contrast: "more" });
  assert.equal(await countsPage.locator(".todo").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(244, 247, 250)");
  await countsPage.close();

  const dark = await browser.newPage({ viewport: { width: 320, height: 460 }, timezoneId: "Asia/Shanghai", colorScheme: "dark" });
  const longTasks = ten.map(task => task.id === "seed-0" ? { ...task, title: "确认周五会议时间并整理需要提前准备的材料" } : task);
  await dark.addInitScript(installDesktopFixture, { tasks: longTasks, material: "liquidGlass" });
  await dark.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await dark.goto(base);
  await settled(dark);
  await dark.getByRole("button", { name: "今天 3", exact: true }).click();
  const darkContrast = await contrastCheck(dark, 255);
  assert.ok(Object.values(darkContrast.text).every(value => value >= 4.5) && darkContrast.checkbox >= 3, JSON.stringify(darkContrast));
  await dark.getByRole("button", { name: "修改：确认周五会议时间并整理需要提前准备的材料", exact: true }).waitFor();
  assert.ok(await dark.locator(".task-row").nth(1).evaluate(row => {
    const title = row.querySelector(".task-title").getBoundingClientRect();
    const date = row.querySelector(".date-button").getBoundingClientRect();
    const check = row.querySelector(".task-check").getBoundingClientRect();
    return title.height > 40 && check.right <= title.left && title.right <= date.left;
  }));
  if (process.env.TODO_SCREENSHOT) await dark.screenshot({ path: process.env.TODO_SCREENSHOT.replace(".png", "-dark.png") });
  await dark.emulateMedia({ forcedColors: "active" });
  assert.equal(await dark.locator(".task-check").first().evaluate(node => getComputedStyle(node).appearance), "auto");
  await dark.close();

  for (const material of ["opaque", "unknown", "mica", "vibrancy"]) {
    const fallback = await browser.newPage({ viewport: { width: 360, height: 460 }, colorScheme: "light" });
    await fallback.addInitScript(installDesktopFixture, { tasks: [], material });
    await fallback.goto(base);
    await settled(fallback);
    const expected = material === "unknown" ? "opaque" : material;
    await fallback.locator(`.todo[data-material='${expected}']`).waitFor();
    if (expected === "opaque") assert.equal(await fallback.locator(".todo").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(244, 247, 250)");
    if (material === "unknown") {
      await fallback.evaluate(() => {
        window.todoFixture.material = "liquidGlass";
        window.dispatchEvent(new Event("focus"));
      });
      await fallback.locator(".todo[data-material='liquidGlass']").waitFor();
    }
    await fallback.close();
  }
  console.log("Material contract, opaque preference and high-contrast fallback PASS; light/dark visible text contrast ≥ 4.5 and checkbox border ≥ 3 over worst-case canvases.");
  console.log("PASS: Chromium 360/320px, IME, rename/cancel, dates, views, counts, completion/restoration, deletion/undo, lost receipt retry, pin IPC, backup validation & confirmation, wrap, rollover.");
}

try { await run(); } finally { await browser?.close(); server.kill(); }
