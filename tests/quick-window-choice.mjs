import assert from "node:assert/strict";

function installWindowPrompt() {
  Object.defineProperty(navigator, "platform", { value: "MacIntel" });
  const bugs = window.quickFixture.bugs = {
    reads: [], starts: [], ai: [], requests: [],
    prompt: { requestId: 7, windows: [
      { instance: 1, position: 1, tabs: 3, active: true, project: false },
      { instance: 2, position: 1, tabs: 6, active: false, project: true },
    ] },
  };
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "quick_yunxiao_preview") {
      bugs.requests.push(structuredClone(args));
      if (!args.windowChoice) return structuredClone(bugs.prompt);
      const expected = bugs.prompt.windows.length === 1 ? 0 : 1;
      if (args.windowChoice.requestId !== 7 || args.windowChoice.index !== expected) throw "窗口选择不匹配";
    }
    return invoke(command, args);
  };
}

export async function checkWindowChoice(browser, base, fixture, width) {
  const page = await browser.newPage({ viewport: { width, height: 264 }, colorScheme: width === 320 ? "dark" : "light",
    timezoneId: "Asia/Shanghai", permissions: ["clipboard-write"] });
  page.setDefaultTimeout(6000);
  await page.clock.install({ time: new Date("2026-12-29T03:00:00Z") });
  await page.addInitScript({ content: `(${fixture.toString()})(); (${installWindowPrompt.toString()})();` });
  await page.goto(base);
  const input = page.getByRole("combobox", { name: "今天要做什么？" });
  const select = page.getByRole("combobox", { name: /选择一个/ });
  const button = name => page.getByRole("button", { name, exact: true });
  const read = button("读取云效缺陷");
  const useWindow = button("在所选窗口读取");
  const useTab = button("读取所选标签");
  const approve = button("加入并授权本次联动");
  const request = { url: "https://devops.aliyun.com/projex/project/demo/bug/BMS-218", via: "chrome" };
  const taskRequest = { ...request, url: request.url.replace("/bug/", "/task/") };
  const chosen = { ...request, windowChoice: { requestId: 7, index: 1 } };
  const requests = () => page.evaluate(() => window.quickFixture.bugs.requests);
  const checkLayout = async name => {
    const height = await page.evaluate(() => window.quickFixture.expands.at(-1).contentHeight);
    await page.setViewportSize({ width, height });
    assert.ok(await page.locator(".quick").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), name);
    if (process.env.TODO_QUICK_SCREENSHOT) {
      await page.screenshot({ path: process.env.TODO_QUICK_SCREENSHOT.replace(".png", `-${name}-${width}.png`) });
    }
  };
  const selectSecond = async (confirm = useWindow) => {
    await read.click();
    await select.waitFor();
    await page.clock.fastForward(900);
    assert.ok(await confirm.isDisabled(), "没有默认选择");
    assert.equal(await approve.count(), 0);
    await select.click();
    const list = page.getByRole("listbox");
    if (confirm === useWindow) {
      await checkLayout("window-menu");
      assert.ok(await list.evaluate(el => el.closest(".quick") && el.scrollWidth <= el.clientWidth));
      await select.press("ArrowDown");
      await select.press("Escape");
      assert.ok(await select.evaluate(el => document.activeElement === el));
      assert.ok(await confirm.isDisabled(), "取消选择不应启用读取");
      await select.press("Enter");
      await select.press("End");
      await select.press("Enter");
    } else {
      await list.getByRole("option", { name: /标签 7.*当前/ }).click();
    }
    await list.waitFor({ state: "detached" });
    assert.ok(await confirm.isEnabled());
  };

  await input.focus();
  await page.evaluate(() => {
    const { bugs } = window.quickFixture;
    bugs.dates = true;
    bugs.override = { opened: false };
  });
  await page.evaluate(url => navigator.clipboard.writeText(url), taskRequest.url);
  await input.press("ControlOrMeta+v");
  const secondWindow = page.getByRole("button", { name: /实例 2.*6 个标签.*同项目/ });
  await secondWindow.waitFor();
  await page.getByText(/后台读取任务.*按粘贴设置处理/).waitFor();
  await page.clock.fastForward(900);
  await checkLayout("pasted-window-choice");
  assert.equal(await useWindow.count(), 0);
  await secondWindow.evaluate(el => el.click());
  await input.press("Enter");
  assert.deepEqual(await requests(), [{ ...taskRequest, paste: true }], "不能自动猜测窗口，回车和合成点击不能代选");
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.starts), []);
  await secondWindow.click();
  await page.waitForFunction(() => window.quickFixture.bugs.starts.length > 0);
  assert.deepEqual(await requests(), [
    { ...taskRequest, paste: true }, { ...taskRequest, windowChoice: chosen.windowChoice, paste: true },
  ], "任务也支持处理中，粘贴后选定目标即联动，不再确认");
  assert.equal(await input.inputValue(), "");
  assert.equal(await approve.count(), 0);
  assert.deepEqual(await page.evaluate(() => {
    const { bugs, calls, hidden } = window.quickFixture;
    return [bugs.starts.map(({ token, day }) => ({ token, day })), bugs.ai, calls, hidden];
  }), [[{ token: "b".repeat(32), day: "2026-12-29" }], [], [], 0]);
  await page.evaluate(() => {
    const { bugs } = window.quickFixture;
    bugs.requests.length = 0;
    bugs.reads.length = 0;
    bugs.starts.length = 0;
    bugs.dates = false;
    delete bugs.override;
  });
  await input.fill(request.url);
  await page.getByText(/请先打开缺陷详情，再切到同一窗口的其他标签/).waitFor();
  await selectSecond();
  await page.getByText("只读取所选窗口里已打开的后台缺陷详情页。", { exact: true }).waitFor();
  assert.match(await select.innerText(), /实例 2.*6 个标签.*同项目/);
  await checkLayout("window-choice");
  await input.press("Enter");
  await useWindow.evaluate(el => el.click());
  assert.deepEqual(await requests(), [request], "选择、地址栏回车和合成点击均不能确认窗口");
  await button("取消选择").click();
  await page.clock.fastForward(900);
  assert.equal(await input.inputValue(), request.url);
  assert.deepEqual(await requests(), [request]);

  await page.evaluate(() => { window.quickFixture.bugs.override = { opened: false }; });
  await selectSecond();
  await useWindow.click();
  await page.getByRole("heading", { name: /BMS-218.*登录页提交校验/ }).waitFor();
  await page.getByText("已复用原标签").waitFor();
  await approve.waitFor();
  await checkLayout("window-preview");
  assert.deepEqual(await requests(), [request, request, chosen]);

  const tab = { instance: 1, position: 1, tabs: 10, tabIndex: 2, active: false, project: true };
  const current = { ...tab, tabIndex: 7, active: true };
  const tabUrl = request.url + "T";
  await input.fill(tabUrl);
  await page.evaluate(windows => {
    const bugs = window.quickFixture.bugs;
    bugs.prompt.windows = windows;
    bugs.override = { opened: false, token: "", blocked: "已读取所选标签。" };
  }, [tab, current]);
  await selectSecond(useTab);
  await page.getByText("只预览所选标签，不会新开页面或更新云效。", { exact: true }).waitFor();
  assert.equal(await useWindow.count(), 0);
  assert.match(await select.innerText(), /窗口 1.*标签 7.*当前/);
  await input.press("Enter");
  await useTab.evaluate(el => el.click());
  assert.equal((await requests()).length, 4, "仅真实点击指定按钮才读取所选标签");
  await checkLayout("tab-choice");
  await useTab.click();
  await page.getByText("已复用原标签").waitFor();
  await page.getByRole("alert").filter({ hasText: "仅可预览" }).waitFor();
  await checkLayout("tab-preview");
  assert.equal(await page.getByText("本次新开标签").count(), 0);
  assert.deepEqual((await requests()).at(-1), { ...chosen, url: tabUrl });
  assert.equal(await approve.count(), 0);

  await input.fill(request.url + "A");
  await page.evaluate(() => { window.quickFixture.bugs.readError = "窗口已变化"; });
  await selectSecond(useTab);
  await useTab.click();
  await page.getByRole("alert").filter({ hasText: "窗口已变化" }).waitFor();
  assert.equal(await approve.count(), 0);
  await page.clock.fastForward(900);
  await page.evaluate(() => { window.quickFixture.bugs.readError = null; });
  const badPreviews = [{ windows: [], requestId: 7 }, { opened: false },
    { opened: true, token: "", blocked: "不是原标签" }];
  for (const override of badPreviews) {
    await page.evaluate(value => { window.quickFixture.bugs.override = value; }, override);
    await selectSecond(useTab);
    await useTab.click();
    await page.getByRole("alert").filter({ hasText: "信息不完整" }).waitFor();
    assert.equal(await select.count(), 0);
    assert.equal(await approve.count(), 0, "选取同地址标签只能预览");
    await page.clock.fastForward(900);
  }

  const win = { instance: 1, position: 1, tabs: 10, active: true, project: true };
  const invalid = [[win, win], [win, { ...win, position: 2, tabs: 0 }], [tab, tab], [tab, win],
    [tab, { ...current, tabIndex: 0 }], [tab, { ...current, tabIndex: 11 }], [tab, { ...current, tabIndex: null }],
    [tab, { ...current, tabs: 9 }], [{ ...tab, active: true }, current]];
  for (const [i, windows] of invalid.entries()) {
    await input.fill(request.url + "B" + i);
    await page.evaluate(options => { window.quickFixture.bugs.prompt.windows = options; }, windows);
    await read.click();
    await page.getByRole("alert").filter({ hasText: "信息不完整" }).waitFor();
    assert.equal(await select.count(), 0);
    assert.equal(await approve.count(), 0);
  }
  assert.deepEqual(await page.evaluate(() => {
    const { bugs, calls } = window.quickFixture;
    return [bugs.requests.length, bugs.reads.length, bugs.starts.length, bugs.ai.length, calls.length];
  }), [7 + badPreviews.length * 2 + invalid.length, 3 + badPreviews.length, 0, 0, 0]);

  const warning = page.getByText("部分 Chrome 窗口无法核对", { exact: true });
  for (const options of [[current], [tab, current]]) {
    const single = options.length === 1;
    const url = request.url + "P" + options.length;
    const before = (await requests()).length;
    await input.fill(url);
    await page.evaluate(windows => {
      const bugs = window.quickFixture.bugs;
      bugs.prompt = { requestId: 7, partial: true, windows };
      bugs.override = { opened: false, token: "", blocked: "部分窗口无法核对。" };
    }, options);
    if (single) {
      await read.click();
      await warning.waitFor();
      await page.clock.fastForward(900);
      assert.equal(await page.locator("#yunxiao-window").count(), 0);
      await page.getByText(/窗口 1.*标签 7.*当前/).waitFor();
      assert.ok(await useTab.isEnabled());
    } else {
      await selectSecond(useTab);
      await warning.waitFor();
    }
    assert.equal(await page.getByText(/多个标签打开了同一缺陷/).count(), 0);
    assert.equal(await approve.count(), 0);
    await checkLayout(single ? "partial-single" : "partial-multi");
    await input.press("Enter");
    await useTab.press("Enter");
    await useTab.evaluate(el => el.click());
    assert.equal((await requests()).length, before + 1, "只允许显式点击已匹配的标签");
    await useTab.click();
    await page.getByText("已复用原标签").waitFor();
    assert.deepEqual((await requests()).slice(before), [
      { ...request, url }, { ...request, url, windowChoice: { requestId: 7, index: single ? 0 : 1 } },
    ]);
    assert.equal(await approve.count(), 0);
  }

  for (const prompt of [{ windows: [tab, current] }, { partial: true, windows: [current] }]) {
    const url = taskRequest.url + (prompt.partial ? "Partial" : "Duplicate");
    await page.evaluate(async ({ url, prompt }) => {
      const { bugs } = window.quickFixture;
      bugs.prompt = { requestId: 7, ...prompt };
      bugs.override = { opened: false, token: "", blocked: "仅限核对标签。" };
      await navigator.clipboard.writeText(url);
    }, { url, prompt });
    const before = (await requests()).length;
    await input.selectText();
    await input.press("ControlOrMeta+v");
    const target = page.getByRole("button", { name: /窗口 1.*标签 7.*当前/ });
    await target.waitFor();
    if (!prompt.partial) await page.getByText("多个标签打开了同一任务，请选择一个").waitFor();
    await page.clock.fastForward(900);
    await target.click();
    await page.getByRole("alert").filter({ hasText: "仅可预览" }).waitFor();
    assert.deepEqual((await requests()).slice(before), [
      { ...request, url, paste: true }, { ...request, url, paste: true, windowChoice: { requestId: 7, index: prompt.partial ? 0 : 1 } },
    ]);
    assert.equal(await approve.count(), 0);
    assert.equal(await input.inputValue(), url);
    assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.starts), []);
  }

  const invalidPartial = [
    { windows: [current] }, { partial: true, windows: [] }, { partial: true, windows: [win] },
    { partial: true, windows: [win, { ...win, position: 2 }] }, { partial: true, windows: [tab, win] },
    { partial: "true", windows: [tab, current] }, { partial: true, windows: [{ ...tab, tabIndex: 0 }] },
  ];
  for (const [i, value] of invalidPartial.entries()) {
    await input.fill(request.url + "Q" + i);
    await page.evaluate(prompt => { window.quickFixture.bugs.prompt = { requestId: 7, ...prompt }; }, value);
    await read.click();
    await page.getByRole("alert").filter({ hasText: "信息不完整" }).waitFor();
    assert.equal(await useTab.count(), 0);
    assert.equal(await useWindow.count(), 0);
    assert.equal(await approve.count(), 0);
  }
  assert.deepEqual(await page.evaluate(() => {
    const { bugs, calls } = window.quickFixture;
    return [bugs.starts.length, bugs.ai.length, calls.length];
  }), [0, 0, 0]);
  await page.close();
  console.log("PASS: explicit Chrome window choice, same-window tabs, partial single/multiple read-only confirmation and stale selections", width);
}
