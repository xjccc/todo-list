import assert from "node:assert/strict";

export async function exerciseParkedDraft(page, modal, button, fits) {
  const data = () => page.evaluate(() => window.automationFixture);
  // Advance the activation guard between intentional transitions.
  async function advance(control) {
    await control.click();
    await page.clock.fastForward(700);
  }
  const prompt = "只在编辑器内保留的说明";
  const original = {
    id: "original", name: "旧操作", taskId: "local", enabled: true, trigger: "due", offsetMinutes: -10,
    workitemId: "", requireStatus: "",
    steps: [{ kind: "appClick", app: "备忘录", target: "保存", text: "", confirm: true }],
  };
  await page.evaluate(rule => {
    const f = window.automationFixture;
    f.plugins.session = true;
    f.rules = [rule];
    f.quickShows = [];
    f.unexpected = [];
    f.permission = { state: "granted", detail: "" };
    const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = async (cmd, args) => {
      if (cmd === "show_quick_entry") {
        f.quickShows.push(Object.keys(args ?? {}));
        if (f.quickShows.length === 1) throw "快速录入窗口不可用，请稍后重试。";
        window.dispatchEvent(new Event("blur"));
        return;
      }
      if (cmd.startsWith("quick_yunxiao_") || ["quick_entry_submit", "save_shortcut"].includes(cmd)) f.unexpected.push(cmd);
      if (cmd === "automation_list" && f.failNextList) {
        f.failNextList = false;
        throw "列表读取失败";
      }
      if (cmd === "automation_save" && args.rule.id === rule.id) {
        f.attempt = structuredClone(args);
        if (args.expected?.name !== f.rules[0].name) throw "操作已更改，请重新核对";
      }
      return invoke(cmd, args);
    };
  }, original);
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await button("编辑").click();
  await modal.getByLabel("操作名称").fill("未保存操作");
  const background = modal.getByRole("checkbox", { name: "仅后台操作", exact: true });
  assert.equal(await background.isChecked(), false, "an existing rule keeps its original execution mode");
  const name = modal.getByLabel("操作名称");
  const dragCount = () => page.evaluate(() => window.todoFixture.dragCount ?? 0);
  const drag = async (x, y) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 10, { steps: 3 });
    await page.mouse.up();
  };
  const heading = modal.getByRole("heading", { name: "自定义操作" });
  const { x, y } = await heading.boundingBox();
  const count = await dragCount();
  await drag(x + 8, y + 8);
  await drag(page.viewportSize().width / 2, 5);
  assert.equal(await dragCount(), count + 2, "title and top edge both move the main window");
  await heading.click({ button: "right" });
  await name.click();
  assert.equal(await button("取消").count(), 0);
  await button("返回操作列表").click();
  const keep = button("继续编辑");
  await keep.waitFor();
  assert.equal(await dragCount(), count + 2);
  assert.deepEqual(await modal.getByRole("button").allTextContents(), ["继续编辑", "放弃修改"]);
  assert.equal(await keep.evaluate(el => el === document.activeElement), true);
  assert.equal(await name.isVisible(), false);
  await fits("leave-draft");
  await keep.click();
  assert.equal(await name.inputValue(), "未保存操作");
  await name.focus();
  await page.keyboard.down("Escape");
  await keep.waitFor();
  await page.keyboard.down("Escape");
  await modal.dispatchEvent("cancel", { bubbles: false, cancelable: true });
  await page.keyboard.up("Escape");
  assert.equal(await keep.isVisible(), true, "a held Escape and native cancel cannot navigate twice");
  await page.keyboard.press("Escape");
  await name.waitFor();
  assert.equal(await name.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Escape");
  await keep.waitFor();
  await modal.evaluate(dialog => {
    dialog.dispatchEvent(new Event("cancel", { cancelable: false }));
    dialog.close();
  });
  await name.waitFor();
  assert.equal(await button("重新打开执行中心").count(), 0);
  assert.equal(await name.inputValue(), "未保存操作");
  assert.deepEqual((await data()).writes, []);
  await button("重新描述").click();
  await modal.getByLabel("描述自动化需求").fill(prompt);
  const park = button("暂存草稿"), restore = button("恢复草稿");
  assert.equal(await park.count(), 1);
  await fits("editing-draft");
  const quick = button("快速录入");
  await quick.click();
  await modal.getByText("快速录入窗口不可用，请稍后重试。").waitFor();
  assert.equal(await modal.getByLabel("描述自动化需求").inputValue(), prompt);
  await page.clock.fastForward(700);
  await quick.evaluate(node => { node.click(); node.click(); });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(700);
  assert.deepEqual((await data()).quickShows, [[], []]);
  assert.equal(await modal.getByLabel("描述自动化需求").inputValue(), prompt);
  await advance(park);
  await page.evaluate(() => {
    window.automationFixture.runs = [{
      id: 1, ruleId: "original", taskId: "local", name: "待核对", scheduledAt: "2026-12-29",
      status: "pending", stepIndex: 0, detail: "点击 #check", output: "",
    }];
  });
  await button("执行记录").click();
  const skip = button("跳过"), approve = button("确认执行");
  await skip.click({ trial: true });
  await advance(button("关闭执行中心"));
  await keep.click();
  assert.equal(await skip.isDisabled(), true);
  assert.equal(await approve.isDisabled(), true);
  await skip.evaluate(el => el.click());
  assert.deepEqual((await data()).decisions, []);
  await page.clock.fastForward(700);
  assert.equal(await skip.isEnabled(), true);
  await page.evaluate(() => { window.automationFixture.runs = []; });
  await advance(button("模板"));
  await fits("parked-draft");
  const title = modal.getByRole("heading", { name: "执行中心", exact: true });
  assert.ok((await title.boundingBox()).height <= (await quick.boundingBox()).height, "title fits on one line");
  await advance(quick);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.deepEqual((await data()).quickShows, [[], [], []]);
  assert.equal(await restore.isVisible(), true);
  assert.equal(await modal.getByLabel("描述自动化需求").count(), 0);
  assert.equal(await page.evaluate(value => JSON.stringify([localStorage, sessionStorage]).includes(value), prompt), false);
  await advance(button("导入模板"));
  await modal.getByLabel("模板内容").fill(JSON.stringify({
    format: "todo-list-template", version: 1, name: "另一个模板", trigger: "manual", offsetMinutes: 0,
    steps: [{ kind: "draft", text: "模板正文" }],
  }));
  await advance(button("继续编辑"));
  assert.ok(await background.isChecked(), "an imported template starts a new background-only draft");
  assert.equal(await park.count(), 0, "another editor cannot overwrite the parked draft");
  await advance(button("预览操作"));
  await advance(button("保存模板"));
  await modal.getByText("模板已保存").waitFor();
  await button("连接").click();
  if (await page.evaluate(()=>navigator.platform.startsWith("Mac"))) await button("配置 API 和 Webhook").click();
  const token = modal.getByLabel("云效个人访问令牌", { exact: true });
  await token.fill("fixture");
  assert.equal(await restore.isDisabled(), true);
  await button("关闭执行中心").click();
  await modal.getByText(/只放弃当前修改/).waitFor();
  await button("放弃修改").click();
  assert.equal(await token.inputValue(), "");
  await modal.evaluate(element => element.close());
  await button("重新打开执行中心").click();
  await button("关闭执行中心").click();
  await modal.getByText(/关闭会丢弃暂存草稿/).waitFor();
  await fits("close-parked-draft");
  assert.equal(await quick.isVisible(), false);
  await advance(button("继续编辑"));
  await advance(restore);
  assert.equal(await modal.getByLabel("描述自动化需求").inputValue(), prompt);
  await button("返回编辑").click();
  assert.equal(await modal.getByLabel("操作名称").inputValue(), "未保存操作");
  assert.equal(await background.isChecked(), false, "the restored draft keeps its own execution mode");
  await button("预览操作").click();
  await modal.getByText(/已就绪/).first().waitFor();
  await page.evaluate(() => {
    window.automationFixture.rules[0].name = "其他窗口的修改";
    window.automationFixture.failNextList = true;
  });
  await advance(park);
  await modal.getByText("读取失败，请刷新后再操作。").waitFor();
  assert.equal(await restore.isDisabled(), true, "keep the draft parked while saving is blocked");
  await advance(button("刷新执行中心"));
  await modal.getByText("其他窗口的修改").waitFor();
  await advance(restore);
  assert.equal(await name.inputValue(), "未保存操作");
  assert.equal(await button("保存并启用").count(), 0, "a stale review cannot save");
  await advance(button("预览操作"));
  await button("保存并启用").click();
  await modal.getByText(/操作已更改/).waitFor();
  const f = await data();
  assert.equal(f.aiSettingsReads, 0, "editing, parking and resuming must not inspect Keychain");
  assert.equal(f.preflights.length, 2);
  assert.deepEqual(f.attempt.expected, original);
  assert.deepEqual(f.unexpected, []);
  assert.deepEqual(f.writes.map(write => [write.rule.name, write.rule.enabled]), [["另一个模板", false]]);
  assert.deepEqual([f.saves, f.proposals, f.starts, f.decisions], [[], [], [], []]);
}
