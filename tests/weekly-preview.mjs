import assert from "node:assert/strict";

async function visibleWithoutScrolling(locator) {
  await locator.waitFor();
  assert.ok(await locator.evaluate(element => {
    const area = element.closest(".panel-scroll") ?? element.closest("dialog");
    const bounds = area.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return rect.top >= bounds.top && rect.bottom <= bounds.bottom &&
      element.scrollHeight <= element.clientHeight;
  }));
}

async function checkReferenceDate(modal, date) {
  const controls = [modal.getByRole("combobox", { name: "会话服务" }), date, modal.getByLabel("待办标题关键词")];
  const fields = await Promise.all(controls.map(control => control.evaluate(element => {
    const { left, width, height } = element.getBoundingClientRect();
    if (element.scrollWidth > element.clientWidth) return null;
    return { left, width, height };
  })));
  assert.ok(fields.every(Boolean), "周报控件不能与容器重叠或裁切");
  assert.deepEqual(fields[1], fields[0], "参考日期与会话服务应对齐");
  assert.deepEqual(fields[1], fields[2], "参考日期与待办标题关键词应对齐");
}

export async function exerciseWeeklyPreview(page, modal, button, fits) {
  await page.evaluate(() => Object.assign(window.automationFixture.plugins, { session: true, feishu: true }));
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await modal.getByText("更多示例与模板").click();
  await button("飞书周报").click();
  const channel = modal.getByRole("combobox", { name: "写入方式" });
  if (await channel.getAttribute("value") !== "chrome") {
    await channel.click();
    await modal.getByRole("option", { name: "Google Chrome（Mac）" }).click();
  }
  const date = modal.getByLabel("参考日期");
  await date.waitFor();
  await checkReferenceDate(modal, date);
  await date.fill("2026-12-27");
  await checkReferenceDate(modal, date);
  await modal.getByLabel("按周选取待办").uncheck();
  const supplement = "本周工作，示例甲，接口联调\n下周计划，示例乙，验证修复";
  await modal.getByLabel("补充资料").fill(supplement);
  await modal.getByLabel("会话指令").fill("只根据补充资料生成两行");
  const link = modal.getByLabel("飞书链接");
  const wiki = "https://example.feishu.cn/wiki/sample";
  await modal.getByLabel("文档内标题").fill("测试成员");
  const preview = button("预览操作");
  for (const value of ["", `[链接](${wiki})`]) {
    await link.fill(value);
    await preview.click();
    await visibleWithoutScrolling(modal.getByRole("alert").filter({ hasText: "飞书链接" }));
    assert.ok(await link.evaluate(field => field === document.activeElement));
  }
  await fits("weekly-invalid-link");

  await link.fill(wiki + "?share=x");
  await preview.click();
  await visibleWithoutScrolling(modal.getByRole("alert").filter({ hasText: /第 2 步.*不含参数/ }));
  await fits("weekly-preview-blocked");
  await button("返回修改").click();
  assert.equal(await modal.getByLabel("补充资料").inputValue(), supplement);
  await link.fill(wiki);
  await preview.click();
  await visibleWithoutScrolling(modal.getByText("已预览 · 未执行"));
  await visibleWithoutScrolling(modal.locator(".preview").getByText("飞书 · 20261227-周报 · 测试成员"));
  assert.equal(await modal.getByRole("alert").count(), 0);
  await modal.locator("footer button.primary:enabled").waitFor();
  await fits("weekly-preview-ready");
  const { starts, proposals, decisions, writes, preflights } = await page.evaluate(() => window.automationFixture);
  assert.deepEqual([starts, proposals, decisions, writes, preflights], [[], [], [], [], []]);
}
