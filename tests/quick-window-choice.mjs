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
      if (args.windowChoice.requestId !== 7 || args.windowChoice.index !== 1) throw "窗口选择不匹配";
    }
    return invoke(command, args);
  };
}

export async function checkWindowChoice(browser, base, fixture, width) {
  const page = await browser.newPage({ viewport: { width, height: 264 }, colorScheme: width === 320 ? "dark" : "light" });
  page.setDefaultTimeout(6000);
  await page.clock.install({ time: new Date("2026-12-29T03:00:00Z") });
  await page.addInitScript({ content: `(${fixture.toString()})(); (${installWindowPrompt.toString()})();` });
  await page.goto(base);
  const input = page.getByRole("combobox", { name: "今天要做什么？" });
  const select = page.getByRole("combobox", { name: /选择一个/ });
  const button = name => page.getByRole("button", { name, exact: true });
  const read = button("读取云效缺陷");
  const useWindow = button("在所选窗口读取");
  const approve = button("加入并授权本次联动");
  const request = { url: "https://devops.aliyun.com/projex/project/demo/bug/BMS-218", via: "chrome" };
  const chosen = { ...request, windowChoice: { requestId: 7, index: 1 } };
  const requests = () => page.evaluate(() => window.quickFixture.bugs.requests);
  const selectSecond = async () => {
    await read.click();
    await select.waitFor();
    await page.clock.fastForward(900);
    assert.ok(await useWindow.isDisabled(), "没有默认选择");
    assert.equal(await approve.count(), 0);
    await select.selectOption({ index: 2 }); // The first option is a placeholder.
    assert.ok(await useWindow.isEnabled());
  };

  await input.fill(request.url);
  await selectSecond();
  assert.match(await select.locator("option:checked").innerText(), /实例 2.*6 个标签.*同项目/);
  const height = await page.evaluate(() => window.quickFixture.expands.at(-1).contentHeight);
  await page.setViewportSize({ width, height });
  assert.ok(await page.locator(".quick").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  if (process.env.TODO_QUICK_SCREENSHOT) {
    await page.screenshot({ path: process.env.TODO_QUICK_SCREENSHOT.replace(".png", `-window-choice-${width}.png`) });
  }
  await input.press("Enter");
  await useWindow.evaluate(el => el.click());
  assert.deepEqual(await requests(), [request], "选择、地址栏回车和合成点击均不能确认窗口");
  await button("取消选择").click();
  await page.clock.fastForward(900);
  assert.equal(await input.inputValue(), request.url);
  assert.deepEqual(await requests(), [request]);

  await selectSecond();
  await useWindow.click();
  await page.getByText(/云效账号.*示例用户/).waitFor();
  await approve.waitFor();
  assert.deepEqual(await requests(), [request, request, chosen]);

  await input.fill(request.url + "A");
  await page.evaluate(() => { window.quickFixture.bugs.readError = "窗口已变化"; });
  await selectSecond();
  await useWindow.click();
  await page.getByRole("alert").filter({ hasText: "窗口已变化" }).waitFor();
  assert.equal(await approve.count(), 0);
  await page.clock.fastForward(900);
  await page.evaluate(() => {
    const bugs = window.quickFixture.bugs;
    bugs.readError = null;
    bugs.override = { windows: [], requestId: 7 };
  });
  await selectSecond();
  await useWindow.click();
  await page.getByRole("alert").filter({ hasText: "信息不完整" }).waitFor();
  assert.equal(await select.count(), 0, "预览与选窗混合的响应不得打开选择器");
  assert.equal(await approve.count(), 0);

  await input.fill(request.url + "B");
  await page.evaluate(() => { window.quickFixture.bugs.prompt.windows[1].tabs = 0; });
  await read.click();
  await page.getByRole("alert").filter({ hasText: "信息不完整" }).waitFor();
  assert.equal(await select.count(), 0);
  assert.equal(await approve.count(), 0);
  assert.deepEqual(await page.evaluate(() => {
    const { bugs, calls } = window.quickFixture;
    return [bugs.requests.length, bugs.reads.length, bugs.starts.length, bugs.ai.length, calls.length];
  }), [8, 3, 0, 0, 0]);
  await page.close();
  console.log("PASS: explicit Chrome window choice, cancel, stale and malformed selections, preview only", width);
}
