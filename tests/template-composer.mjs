import assert from "node:assert/strict";

export async function exerciseNaturalTemplate(page, modal, button, fits) {
  const state = () => page.evaluate(() => window.automationFixture);
  const advance = async name => {
    await button(name).click();
    await page.clock.fastForward(700);
  };
  await button("更多设置").click();
  await button("执行中心").click();
  await button("模板").click();
  await button("添加模板").click();
  const input = modal.getByLabel("描述自动化需求");
  await input.fill("https://example.org/team");
  const chooseAi = modal.getByText("用 AI 起草模板");
  await chooseAi.waitFor();
  assert.equal(await button("AI 生成模板").count(), 0);
  await fits("template-local");
  await advance("本机解析");
  await advance("保存模板");
  await modal.getByText("模板已保存").waitFor();
  const local = await state();
  assert.equal(local.aiSettingsReads, 0);
  assert.deepEqual([local.proposals, local.writes.length, local.writes[0].rule.enabled], [[], 1, false]);

  await page.evaluate(() => {
    const f = window.automationFixture;
    Object.assign(f.plugins, { session: true, feishu: true });
    window.todoFixture.credential = true;
    Object.assign(window.todoFixture.aiConfig, { enabled: true, profileName: "测试服务", model: "test-local" });
    const step = { app: "", target: "", text: "", field: "", url: "", confirm: true };
    f.proposal = { name: "周报整理", trigger: "manual", offsetMinutes: 0, steps: [
      { ...step, kind: "session", app: "codex", source: "week", text: "按业务成果整理本周工作" },
      { ...step, kind: "feishuTable", via: "chrome", target: "{{周日}}-周报", field: "事项|阶段\n本周工作|下周计划" },
    ] };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { f.copied = text; } } });
  });
  await advance("刷新执行中心");
  await advance("导入模板");
  const description = "让 Codex 整理本周待办，再用 Chrome 填写飞书周报";
  await modal.getByLabel("模板内容").fill(description);
  await advance("用描述创建");
  assert.equal(await input.inputValue(), description);
  assert.equal((await state()).aiSettingsReads, 0);
  await page.evaluate(() => { window.todoFixture.credentialUnknown = true; });
  await chooseAi.click();
  await modal.getByText(/无法确认系统凭据/).waitFor();
  assert.equal(await button("AI 生成模板").count(), 0);
  assert.equal(await input.inputValue(), description);
  await button("取消 AI").click();
  await page.evaluate(() => { window.todoFixture.credentialUnknown = false; });
  await chooseAi.click();
  await modal.getByText(/测试服务 · test-local/).waitFor();
  await modal.getByText(/可能产生费用/).waitFor();
  assert.equal((await state()).aiSettingsReads, 2);
  await fits("template-natural");
  await advance("本机解析");
  await modal.getByRole("alert").waitFor();
  assert.equal(await input.inputValue(), description);
  assert.deepEqual((await state()).proposals, []);
  await button("AI 生成模板").evaluate(node => { node.click(); node.click(); });
  await button("保存模板").waitFor();
  assert.ok(await button("保存模板").isDisabled(), "missing Feishu destination must prevent saving");
  const { proposals } = await state();
  assert.equal(proposals.length, 1);
  assert.deepEqual(Object.keys(proposals[0]).sort(), ["approved", "config", "prompt", "requestId", "template"]);
  assert.deepEqual([proposals[0].prompt, proposals[0].approved, proposals[0].template], [description, true, true]);
  await fits("template-preview");
  await advance("复制模板");
  await advance("返回模板草稿");
  await button("保存模板").waitFor();
  await advance("复制模板");
  await modal.getByLabel("附带可复用文字").check();
  await fits("template-share");
  await advance("复制到剪贴板");
  await button("保存模板").waitFor();
  const f = await state();
  assert.deepEqual([f.writes, f.proposals, f.starts, f.decisions, f.requests], [local.writes, proposals, [], [], []]);
  const copy = JSON.parse(f.copied);
  assert.deepEqual([copy.format, copy.version, copy.name], ["todo-list-template", 1, "周报整理"]);
  assert.deepEqual(copy.steps.map(s => s.kind), ["session", "feishuTable"]);
  assert.deepEqual([copy.steps[0].text, copy.steps[1].target], ["按业务成果整理本周工作", "{{周日}}-周报"]);
  assert.ok(!f.copied.includes(description) && !f.copied.includes("test-local"));
  await advance("返回修改");
  const instruction = modal.getByLabel("会话指令");
  await instruction.fill("按工作阶段整理");
  await advance("复制模板");
  await modal.getByLabel("附带可复用文字").check();
  await modal.getByText("会话指令 · 按工作阶段整理").waitFor();
  await advance("复制到剪贴板");
  assert.equal(await instruction.inputValue(), "按工作阶段整理");
  assert.equal(JSON.parse((await state()).copied).steps[0].text, "按工作阶段整理");
  await advance("重新描述");
  assert.equal(await input.inputValue(), description);
}
