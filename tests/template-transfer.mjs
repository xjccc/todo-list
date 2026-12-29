import assert from "node:assert/strict";

export async function checkPortableTemplates(server) {
  const { exportTemplate, parseTemplate, newTemplate } = await server.ssrLoadModule("/src/templateTransfer.ts");
  const { makeRule, makeStep, actions } = await server.ssrLoadModule("/src/automation.ts");
  const { weeklyDraft } = await server.ssrLoadModule("/src/sessionSteps.ts");
  for (const withText of [false, true]) {
    const weekly = { ...makeRule(null), ...weeklyDraft("codex", "chrome") };
    const source = () => parseTemplate(exportTemplate(weekly, withText)).steps[0].source;
    assert.equal(source(), "week");
    for (const limit of [{ target: "2026-12-27" }, { sourceIds: ["one"] }, { sourceIds: [] }, { field: "测试" }]) {
      weekly.steps[0] = { ...weeklyDraft("codex", "chrome").steps[0], ...limit };
      assert.equal(source(), undefined, "removing a date or filter must not select the recipient's entire week");
    }
    for (const kind of Object.keys(actions)) {
      const rule = { ...makeRule(null), workitemId: "original-item", requireStatus: "原状态", steps: [makeStep(kind)] };
      if (kind === "feishuTable") rule.steps.unshift(makeStep("session"));
      const content = exportTemplate(rule, withText);
      assert.doesNotMatch(content, /original-item|原状态/);
      const copy = newTemplate(parseTemplate(content), "new-item", "新状态");
      assert.deepEqual([copy.workitemId, copy.requireStatus, copy.enabled, copy.taskId], ["new-item", "新状态", false, ""]);
      assert.equal(copy.steps.at(-1).kind, kind);
      assert.ok(copy.steps.every(step => step.confirm));
    }
  }
}

export async function exerciseTemplateTransfer(page, modal, button, fits) {
  const data = () => page.evaluate(() => window.automationFixture);
  const original = {
    id: "private-template", taskId: "", name: "交付周报", enabled: false, trigger: "due", offsetMinutes: -15,
    workitemId: "", requireStatus: "",
    steps: [
      { kind: "session", confirm: true, app: "codex", text: "按成果整理联调进度", target: "2026-12-27",
        source: "week", sourceIds: ["private-selection"], field: "内部关键词", material: "本周私有资料" },
      { kind: "feishuTable", confirm: true, via: "chrome", url: "https://team.feishu.cn/wiki/private",
        app: "原成员姓名", target: "{{周日}}-周报", field: "事项|阶段\n本周工作|下周计划" },
    ],
  };
  await page.evaluate(rule => {
    const f = window.automationFixture;
    f.plugins = { desktop: false, session: true, feishu: true };
    f.rules = [rule];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { f.copied = text; } } });
  }, original);
  await button("更多设置").click();
  await button("执行中心").click();
  await button("模板").click();

  async function copyTemplate(includeText) {
    await button("复制模板").click();
    const option = modal.getByLabel("附带可复用文字");
    assert.equal(await option.isChecked(), false);
    if (includeText) await option.check();
    await modal.locator("footer button.primary:enabled").waitFor();
    await fits(includeText ? "share-template" : "template-structure");
    await button("复制到剪贴板").click();
    await button("导入模板").waitFor();
    const { copied } = await data();
    assert.doesNotMatch(copied, /private-|内部关键词|本周私有资料|原成员姓名|team\.feishu|2026-12-27/);
    assert.doesNotMatch(copied, /"(id|taskId|workitemId|sourceIds|material|enabled|confirm|url|token)"\s*:/);
    return JSON.parse(copied);
  }
  const skeleton = await copyTemplate(false);
  assert.doesNotMatch(JSON.stringify(skeleton), /交付周报|按成果整理联调进度/);
  assert.deepEqual(skeleton.steps.map(s => s.kind), ["session", "feishuTable"]);
  const shared = await copyTemplate(true);
  assert.deepEqual([shared.format, shared.version, shared.name], ["todo-list-template", 1, original.name]);
  assert.equal(shared.steps[0].text, original.steps[0].text);
  assert.equal(shared.steps[0].source, undefined, "fixed selections must not expand to the whole week");
  assert.equal(shared.steps[1].field, original.steps[1].field);

  await button("导入模板").click();
  const input = modal.getByLabel("模板内容");
  const edit = button("继续编辑");
  const [first, second] = shared.steps;
  // An invalid paste must also invalidate an earlier valid preview.
  await input.fill(JSON.stringify(shared));
  await modal.locator("button:enabled").filter({ hasText: "继续编辑" }).waitFor();
  for (const invalid of [
    { ...shared, enabled: true }, { ...shared, version: 2 }, { ...shared, steps: [] },
    { ...shared, steps: [{ ...first, confirm: false }, second] },
    { ...shared, steps: [first, { ...second, url: original.steps[1].url }] },
    { ...shared, steps: [{ ...first, text: "https://example.invalid/private" }, second] },
    { ...shared, steps: [{ kind: "constructor" }] },
  ]) {
    await input.fill(JSON.stringify(invalid));
    await modal.getByRole("alert").first().waitFor();
    assert.ok(await edit.isDisabled());
  }
  await input.fill(JSON.stringify(shared));
  await fits("import-template");
  await modal.evaluate(element => element.close());
  await button("重新打开执行中心").click();
  assert.equal(await input.inputValue(), JSON.stringify(shared));
  await edit.click();
  assert.equal(await modal.getByLabel("飞书链接").inputValue(), "");
  assert.equal(await modal.getByLabel("文档内标题").inputValue(), "");
  assert.equal(await modal.getByLabel("参考日期").inputValue(), "");
  assert.equal(await modal.getByLabel("补充资料").inputValue(), "");
  assert.equal(await modal.getByLabel("按周选取待办").isChecked(), false);
  assert.equal(await modal.getByLabel("会话指令").inputValue(), original.steps[0].text);
  await modal.getByLabel("飞书链接").fill("https://other.feishu.cn/wiki/demo");
  await modal.getByLabel("文档内标题").fill("新成员");
  await button("预览操作").click();
  await modal.getByText(/仅存为模板/).waitFor();
  assert.deepEqual((await data()).writes, []);
  await button("保存模板").click();
  await modal.getByText("模板已保存").waitFor();
  const f = await data();
  assert.equal(f.writes.length, 1);
  const { rule, expected, expectedTask } = f.writes[0];
  assert.notEqual(rule.id, original.id);
  assert.deepEqual([expected, expectedTask, rule.taskId, rule.enabled], [null, null, "", false]);
  assert.deepEqual([rule.trigger, rule.offsetMinutes], ["due", -15]);
  assert.deepEqual(rule.steps.map(step => step.confirm), [true, true]);
  assert.deepEqual([rule.steps[1].via, rule.steps[1].app, rule.steps[1].url], ["chrome", "新成员", "https://other.feishu.cn/wiki/demo"]);
  assert.deepEqual(f.rules, [original, rule]);
  assert.deepEqual(f.materialReads, []);
  assert.deepEqual([f.starts, f.decisions, f.pluginWrites, f.saves, f.proposals, f.requests], [[], [], [], [], [], []]);
}
