import assert from "node:assert/strict";

async function checkBrowserRules(server) {
  const { exportTemplate, parseTemplate, summarizeStep } = await server.ssrLoadModule("/src/templateTransfer.ts");
  const { makeRule, makeStep, mustConfirm, backgroundIssue, browserResultInputs } = await server.ssrLoadModule("/src/automation.ts");
  const { browserStepIssue } = await server.ssrLoadModule("/src/browserTask.ts");
  const read = { ...makeStep("browser"), url:"https://example.org/list?page=1#recent" };
  assert.equal(read.field, "read");
  assert.equal(browserStepIssue(read), "");
  assert.equal(browserStepIssue({...read, url:"https://example.org/search?q=delete"}), "");
  assert.ok(mustConfirm(read.kind));
  for (const url of ["file:///home", "http://example.org", "https://admin:pwd@example.org/",
    "https://@example.org/", "https://example.org:8443", "https://127.0.0.1", "https://[::1]/",
    "https://localhost", "https://device.local", "https://app.internal", "https://app.invalid",
    "https://example.org?q=secret", "https://example.org?access_token=x", "https://example.org#foo?code=x",
    "https://example.org/logout", "https://example.org/admin/%64elete/42", "https://example.org/退出",
    "https://example.org/#/sign-out?next=home", "https://example.org/#/account?op=注销",
    "https://example.org?send=1", "https://example.org?operation=%73ubmit", "https://example.org#action=Checkout",
    "https://example.org?%61uth=x", "https://example.org/" + "a".repeat(2048)])
    assert.ok(browserStepIssue({...read, url}));
  for (const patch of [{ field:"script" }, { text:"ignored" }, { app:"Chrome" }, { confirm:false },
    { sourceIds:[] }, { field:"fill" }, { field:"click" }, { field:"click", target:"确认购买" },
    { target:"密码" }, { target:"x".repeat(101) }, { field:"search", text:"\n搜索" },
    { field:"search", text:"x".repeat(1001) }, { field:"search", text:"{{云效.标题}}" }])
    assert.ok(browserStepIssue({ ...read, ...patch }));
  const search = { ...read, field:"search", text:"{{上一步.结果}}" };
  const fill = { ...read, field:"fill", target:"会议纪要", text:"仅限本机 {{待办.标题}}" };
  assert.ok(browserStepIssue(search));
  assert.ok(browserStepIssue(search, "appRead"));
  assert.equal(browserStepIssue(search, "browser"), "");
  assert.equal(browserStepIssue(fill), "");
  assert.equal(browserStepIssue({ ...read, field:"click", target:"下一页" }), "");
  const codex = { ...makeStep("session"), text:search.text, app:"codex" };
  assert.ok(backgroundIssue([read, codex]));
  const provider = { ...codex, app:"provider" };
  const relay = kind => ({ ...makeStep(kind), confirm:true, text:"整理 " + search.text });
  const chain = [read, relay("draft"), relay("ai"), provider];
  assert.equal(backgroundIssue([read, provider]), "");
  assert.equal(backgroundIssue([...chain, search]), "");
  assert.match(backgroundIssue([...chain, { ...makeStep("feishuTable"), text:"" }]), /第 5 步.*网页结果/);
  assert.deepEqual(browserResultInputs(chain), [false, true, true, true]);
  for (const destination of [codex, relay("appFill"), relay("fill")]) {
    assert.match(backgroundIssue([read, relay("draft"), destination]), /第 3 步.*网页结果/);
    assert.match(backgroundIssue([...chain, destination]), /第 5 步.*网页结果/);
  }
  const independent = { ...relay("draft"), text:"仅使用待办标题 {{待办.标题}}" };
  assert.equal(backgroundIssue([...chain, independent, codex]), "");
  assert.deepEqual(browserResultInputs([read, independent, codex, read, provider]), [false, false, false, false, true]);
  for (const includeText of [false, true]) {
    const exported = exportTemplate({ ...makeRule(null), name:"个人记录", steps:[fill] }, includeText);
    assert.doesNotMatch(exported, /个人记录|example\.org|会议纪要|仅限本机|待办\.标题/);
    const imported = parseTemplate(exported).steps[0];
    assert.deepEqual(imported, {...makeStep("browser"),field:"fill"});
    assert.deepEqual(summarizeStep(imported).missing, ["网页地址","控件名称","预填内容"]);
    const value = JSON.parse(exported);
    const unsafe = [value.steps[0], {kind:"draft", text:search.text}, {kind:"session", app:"codex", text:search.text}];
    assert.throws(() => parseTemplate(JSON.stringify({ ...value, steps:unsafe })), /无法仅在后台/);
    assert.throws(() => parseTemplate(JSON.stringify({ ...value, backgroundOnly:undefined })));
    for (const patch of [{field:"script"}, {field:undefined}, {text:"内容"}, {url:read.url}, {target:fill.target}])
      assert.throws(() => parseTemplate(JSON.stringify({ ...value, steps:[{ ...value.steps[0], ...patch }] })));
  }
}

export async function checkPortableTemplates(server) {
  const { exportTemplate, parseTemplate, newTemplate, isTemplateDescription, summarizeStep } =
    await server.ssrLoadModule("/src/templateTransfer.ts");
  const { makeRule, makeStep, actions, mayFillGoal, yunxiaoEditIssue, mustConfirm, needsConnection, acceptsPrevious } =
    await server.ssrLoadModule("/src/automation.ts");
  await checkBrowserRules(server);
  const legacy = { ...makeRule(null), backgroundOnly: false, steps: [makeStep("openUrl"), makeStep("draft")] };
  const copy = makeRule({id:"local"}, legacy);
  assert.equal(copy.backgroundOnly, true);
  assert.equal(copy.taskId, "local");
  assert.notEqual(copy.id, legacy.id);
  assert.deepEqual(copy.steps.map(step => step.kind), ["openUrl", "draft"]);
  assert.ok(copy.steps.every(step => step.confirm));
  assert.equal(legacy.steps[1].confirm, false);
  assert.equal(legacy.backgroundOnly, false);
  const { pluginIssue } = await server.ssrLoadModule("/src/automationPlugins.ts");
  const url = "https://devops.aliyun.com/projex/project/proj_1/task/T-9";
  const edit = { ...makeStep("yunxiaoEdit"), url, text: "进行中" };
  assert.deepEqual([edit.field, edit.confirm, edit.via, edit.target], ["status", true, "chrome", ""]);
  assert.equal(mustConfirm(edit.kind), true);
  assert.equal(acceptsPrevious(edit.kind, "session"), false);
  assert.equal(needsConnection({ steps: [edit], workitemId: "" }), false);
  assert.equal(pluginIssue({ desktop: false, session: false, feishu: false }, [edit]), "");
  const req = url.replace("/task/", "/req/");
  const { isBugUrl } = await server.ssrLoadModule("/src/yunxiao.ts");
  assert.equal(isBugUrl(req), false);
  const goal = { ...edit, field:"description", text:"目标：完成验收" };
  assert.equal(mayFillGoal({ ...goal, url:req }), true);
  assert.equal(mayFillGoal({ ...goal, url:url.replace("proj_1","req") }), false);
  assert.equal(mayFillGoal({ ...goal, url:req, text:"目标：" }), false);
  assert.equal(yunxiaoEditIssue({...edit, url:req, text:"待开发"}), "");
  for (const suffix of ["/extra", "?ref=1", "#task"]) assert.ok(yunxiaoEditIssue({...edit, url:req+suffix}));
  const log = { ...edit, field: "effort", text: "35", target: "2028-02-29" };
  const edits = [edit, log, { ...edit, field: "plannedStart", text: "2028-02-29" },
    { ...edit, field: "plannedFinish", text: "2028-03-01" }, { ...edit, field: "description", text: "验收\n清单" },
    { ...edit, field: "comment", text: "联调通过", url: url.replace("/task/", "/bug/") }];
  for (const step of edits) assert.equal(yunxiaoEditIssue(step), "");
  for (const patch of [{ confirm: false }, { via: "edge" }, { field: "title" }, { field: "constructor" },
    { app: "Chrome" }, { target: log.target }, { text: "状态\n评论" }, { text: "字".repeat(129) },
    { field: "plannedFinish", text: "2027-02-29" }, { field: "description", text: "{{待办.标题}}" },
    { field: "comment", text: "a\u0000b" }, { field: "comment", text: " a" }, { field: "comment", text: "a".repeat(2001) },
    { url: url + "?query" }, { url: url + "#x" }, { url: url.replace("aliyun.com", "aliyun.com.example") },
    { url: url.replace("/task/", "/story/") }, { source: "week" }]) assert.ok(yunxiaoEditIssue({ ...edit, ...patch }));
  for (const text of ["0", "-1", "01", "1.5", "1e2", "4294967296", 22]) assert.ok(yunxiaoEditIssue({ ...log, text }));
  for (const target of ["", "2027-02-29", "2026-1-2"]) assert.ok(yunxiaoEditIssue({ ...log, target }));
  const rule = { ...makeRule(null), trigger: "manual", steps: edits };
  for (const withText of [false, true]) {
    const content = exportTemplate(rule, withText);
    assert.doesNotMatch(content, /devops\.aliyun|"confirm"/);
    if (!withText) assert.doesNotMatch(content, /进行中|联调通过|2028|"target"|"text"/);
    const plan = parseTemplate(content);
    assert.deepEqual(plan.steps, edits.map(step => ({ ...step, url: "", text: withText ? step.text : "", target: withText ? step.target : "" })));
    const summary = summarizeStep(plan.steps[1]);
    assert.match(summary.title, /Chrome.*登记工时/);
    assert.ok(summary.missing.includes("云效需求、任务或缺陷链接"));
    assert.equal(summary.missing.includes("工时登记日"), !withText);
  }
  const shared = JSON.parse(exportTemplate(rule, true));
  assert.throws(() => parseTemplate(JSON.stringify({ ...shared, trigger: "due" })), /手动/);
  for (const patch of [{ url }, { confirm: true }, { via: "edge" }, { target: log.target }, { field: undefined },
    { field: "unexpected" }, { field: "plannedStart", text: "2027-02-29" }, { field: "effort", text: "-1" }]) {
    const steps = [{ ...shared.steps[0], ...patch }];
    assert.throws(() => parseTemplate(JSON.stringify({ ...shared, steps })));
  }
  const { builtinDraft, defaultTableChannel, weeklyDraft, sessionIssue } = await server.ssrLoadModule("/src/sessionSteps.ts");
  const cell = { ...makeStep("feishuSetCell", "chrome"), url: "https://team.feishu.cn/docx/demo", target: "张三", field: "状态", text: "已完成" };
  assert.equal(sessionIssue(cell), "");
  assert.equal(mustConfirm(cell.kind), true);
  assert.equal(acceptsPrevious(cell.kind, "session"), false);
  assert.equal(pluginIssue({ desktop:false, feishu:true, session:false }, [cell]), "");
  assert.ok(pluginIssue({ desktop:false, feishu:false, session:true }, [cell]));
  assert.equal(sessionIssue({ ...cell, via:undefined }), "");
  for (const patch of [{ url:"https://team.feishu.cn/sheets/demo" }, { confirm:false }, { app:"{{周日}}" }, { target:"" },
    { field:"姓名|状态" }, { text:"＝1" }, { text:"{{待办.标题}}" }, { text:" a" }, { text:"a\tb" },
    { text:"x".repeat(1001) }, { source:"week" }, { url:cell.url+"?x=1" }])
    assert.ok(sessionIssue({...cell,...patch}));
  const entry = { ...cell, kind:"feishuAddRow", target:"", field:"姓名|状态", text:"张三|待处理" };
  assert.equal(sessionIssue(entry), "");
  for (const patch of [{ target:"张三" }, { field:"姓名|姓名" }, { text:"张三" }, { text:"张三|=1" }])
    assert.ok(sessionIssue({...entry,...patch}));
  const doc = { ...makeStep("feishuDocument"), url: "https://team.feishu.cn/docx/demo", text: "进度\n联调" };
  assert.equal(defaultTableChannel(), "cli", "Node SSR can report MacIntel without a browser window");
  assert.ok(!Object.hasOwn(doc, "via"));
  assert.equal(sessionIssue(doc), "");
  assert.match(sessionIssue({...doc, text:"甲\n".repeat(50)}), /50 段/);
  assert.match(sessionIssue({...doc, text:"甲\t乙"}), /控制字符/);
  const wiki = "https://team.feishu.cn/wiki/demo";
  const fixed = builtinDraft("fixed", "provider", "cli");
  assert.equal(fixed.trigger, "manual");
  assert.deepEqual(fixed.steps, [{ ...makeStep("feishuTable", "chrome"), field: weeklyDraft("codex", "cli").steps[1].field }]);
  const local = { ...fixed.steps[0], url: wiki, text: "本周工作|示例甲||接口联调|\n下周计划|示例甲||验收|" };
  assert.equal(pluginIssue({ desktop: false, session: false, feishu: true }, [local]), "");
  assert.equal(sessionIssue(local), "");
  assert.ok(sessionIssue(local, "session"));
  for (const patch of [{ via: undefined }, { confirm: false }, { text: "" }, { text: "本周工作|示例甲||缺列" },
    { text: "本周工作||||" }, { text: "其他|甲|||" }, { text: "本周工作|甲||{{待办.标题}}|" },
    { text: "本周工作|甲||＝1|" }, { text: "本周工作|甲|||\n本周工作|甲|||" }])
    assert.ok(sessionIssue({ ...local, ...patch }));
  for (const withText of [false, true])
    assert.throws(() => exportTemplate({ ...makeRule(null), ...fixed, steps: [local] }, withText), /固定内容/);
  const injected = { kind: local.kind, via: local.via, field: local.field, text: local.text };
  for (const steps of [[injected], [{ kind: "session", app: "provider" }, injected]])
    assert.throws(() => parseTemplate(JSON.stringify({ ...shared, steps })), /不支持的字段/);
  const sheet = { ...makeStep("feishuTable"), via: "chrome", url: wiki, field: "事项|进展\n会议结论" };
  assert.equal(sessionIssue(sheet, "session"), "");
  assert.match(sessionIssue({ ...sheet, url: doc.url }, "session"), /知识库/);
  for (const url of [wiki, doc.url]) assert.equal(sessionIssue({ ...doc, via: "chrome", url }), "");
  for (const url of [doc.url + "?x=1", wiki + "#link", "https://team.feishu.cn/sheets/demo"])
    assert.match(sessionIssue({ ...doc, via: "chrome", url }), /链接/);
  assert.match(sessionIssue({ ...doc, via: "edge" }), /写入方式/);

  // Keep browser mocks synchronous and scoped to creation and import.
  assert.equal(typeof window, "undefined");
  try {
    globalThis.window = { navigator: { platform: "Win32" } };
    assert.equal(defaultTableChannel(), "cli");
    window.navigator.platform = "MacIntel";
    assert.equal(defaultTableChannel(), "chrome");
    for (const kind of ["feishuDocument", "feishuTable"]) assert.equal(makeStep(kind).via, "chrome");
    assert.ok(!Object.hasOwn(makeStep("session"), "via"));
    assert.ok(!Object.hasOwn(makeRule(null, { ...makeRule(null), steps: [doc] }).steps[0], "via"));
    for (const channel of ["chrome", "cli"]) {
      const document = builtinDraft("document", "provider", channel);
      const table = builtinDraft("table", "provider", channel);
      const weekly = builtinDraft("weekly", "provider", channel);
      assert.deepEqual(document.steps.map(step => step.kind), ["feishuDocument"]);
      assert.equal(document.steps[0].text, "");
      assert.deepEqual(table.steps.map(step => step.kind), ["session", "feishuTable"]);
      assert.deepEqual(table.steps[0], { ...makeStep("session"), app: "provider" });
      assert.equal(table.steps[1].app, "");
      assert.equal(table.steps[1].target, "");
      assert.deepEqual(weekly, weeklyDraft("provider", channel));
      assert.equal(weekly.steps[0].source, "week");
      Object.assign(document.steps[0], { url: doc.url, app: "私有标题", text: doc.text });
      for (const draft of [document, table, weekly]) {
        assert.equal(draft.trigger, "manual");
        assert.ok(draft.steps.every(step => step.confirm));
        for (const withText of [false, true]) {
          const content = exportTemplate({ ...makeRule(null), ...draft }, withText);
          assert.doesNotMatch(content, /team\.feishu|私有标题/);
          const last = parseTemplate(content).steps.at(-1);
          for (const step of [draft.steps.at(-1), JSON.parse(content).steps.at(-1), last]) {
            if (channel === "chrome") assert.equal(step.via, "chrome");
            else assert.ok(!Object.hasOwn(step, "via"));
          }
          assert.match(summarizeStep(last).title, channel === "chrome" ? /Chrome/ : /飞书 CLI/);
          if (draft === document) assert.equal(last.text, withText ? doc.text : "");
        }
      }
    }
  } finally {
    delete globalThis.window;
  }
  const portable = JSON.parse(exportTemplate({ ...makeRule(null), steps: [doc] }, false));
  for (const via of ["cli", "edge", null]) {
    portable.steps[0].via = via;
    assert.throws(() => parseTemplate(JSON.stringify(portable)), /写入方式/);
  }
  portable.steps = [{ kind: "openUrl", via: "chrome" }];
  assert.throws(() => parseTemplate(JSON.stringify(portable)), /不支持的字段/);

  for (const text of ["每周五按业务成果整理周报", "在「笔记」填入{{待办.标题}}", "打开 https://example.org",
    "打开[https://example.org/task](https://example.org/task)", "整理{{周日}}-周报"]) {
    assert.equal(isTemplateDescription(text), true, text);
  }
  for (const text of [
    "", "true", "123", '"导入模板"', '["一个操作"]', '{"format":', "version: 2", "｛错误模板｝",
    "todo-list-template", "模板\u202e", "描述".repeat(1001), "```json\n错误\n```",
  ]) assert.equal(isTemplateDescription(text), false, text);

  for (const withText of [false, true]) {
    const rule = { ...makeRule(null), prompt: "仅限本机的原始需求",
      steps: [{ ...makeStep("appFill"), app: "演示应用", target: "#entry", text: "演示正文" }] };
    const serialized = exportTemplate(rule, withText);
    assert.doesNotMatch(serialized, /仅限本机/);
    const summary = summarizeStep(parseTemplate(serialized).steps[0]);
    assert.deepEqual(summary.details, withText ? ["应用 · 演示应用", "控件名称 · #entry", "填入内容 · 演示正文"] : []);
    assert.deepEqual(summary.missing, withText ? [] : ["应用", "控件名称", "填入内容"]);
    assert.throws(() => exportTemplate({ ...rule, name: "含密钥" }, true), /敏感信息/);

    const weekly = { ...makeRule(null), ...weeklyDraft("codex", "chrome") };
    const source = () => parseTemplate(exportTemplate(weekly, withText)).steps[0].source;
    assert.equal(source(), "week");
    for (const limit of [{ target: "2026-12-27" }, { sourceIds: ["one"] }, { sourceIds: [] }, { field: "测试" }]) {
      weekly.steps[0] = { ...weeklyDraft("codex", "chrome").steps[0], ...limit };
      assert.equal(source(), undefined, "removing a date or filter must not select the recipient's entire week");
    }
    for (const kind of Object.keys(actions)) {
      const rule = { ...makeRule(null), backgroundOnly: false, workitemId: "original-item", requireStatus: "原状态", steps: [makeStep(kind)] };
      if (["feishuSetCell", "feishuAppendCell", "feishuAddRow"].includes(kind)) {
        assert.throws(() => exportTemplate(rule, withText), /不能复制/);
        assert.throws(() => parseTemplate(JSON.stringify({ ...shared, steps:[{kind}] })), /不支持导入/);
        continue;
      }
      if (kind === "browser") {
        assert.throws(() => exportTemplate(rule, withText), /仅后台/);
        rule.backgroundOnly = true;
      }
      if (kind === "yunxiaoEdit") rule.trigger = "manual";
      if (kind === "feishuTable") rule.steps.unshift(makeStep("session"));
      const content = exportTemplate(rule, withText);
      assert.doesNotMatch(content, /original-item|原状态/);
      const copy = newTemplate(parseTemplate(content), "new-item", "新状态");
      assert.deepEqual([copy.workitemId, copy.requireStatus, copy.enabled, copy.taskId], ["new-item", "新状态", false, ""]);
      assert.equal(copy.steps.at(-1).kind, kind);
      assert.equal(copy.backgroundOnly, true, "old templates do not grant foreground access");
      assert.ok(summarizeStep(copy.steps.at(-1)).title);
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
    const preview = await modal.locator("section").innerText();
    assert.match(preview, /用 Codex CLI 新建会话/);
    assert.match(preview, /通过 Chrome 填写飞书表格/);
    assert.match(preview, /需补充飞书链接/);
    assert.match(preview, /定位标题可选，留空时须有唯一表格/);
    assert.doesNotMatch(preview, /需补充飞书链接、文档内标题/);
    assert.doesNotMatch(preview, /内部关键词|本周私有资料|原成员姓名|team\.feishu|2026-12-27/);
    assert.equal(preview.includes(original.steps[0].text), includeText);
    assert.equal(preview.includes("需补充会话指令"), !includeText);
    assert.equal(preview.includes("列名 · 事项|阶段"), includeText);
    const raw = modal.getByLabel("即将复制的内容");
    assert.equal(await raw.isVisible(), false);
    await fits(includeText ? "share-template" : "template-structure");
    await modal.getByText("查看模板原文").click();
    const checked = await raw.inputValue();
    await button("复制到剪贴板").click();
    await button("导入模板").waitFor();
    const { copied } = await data();
    assert.equal(copied, checked);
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
  const description = "每周五在「笔记」填写待办标题";
  const describe = button("用描述创建");
  await input.fill(description);
  await describe.waitFor();
  for (const damaged of ['{"format":', "错误".repeat(1001)]) {
    await input.fill(damaged);
    await modal.getByRole("alert").first().waitFor();
    assert.equal(await describe.count(), 0);
    assert.ok(await edit.isDisabled());
  }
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
    assert.equal(await describe.count(), 0);
    assert.equal(await modal.locator("section").count(), 0);
  }
  await input.fill(JSON.stringify(shared));
  await modal.getByText("会话指令 · " + first.text).waitFor();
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
  assert.equal(rule.backgroundOnly, true);
  assert.deepEqual([expected, expectedTask, rule.taskId, rule.enabled], [null, null, "", false]);
  assert.deepEqual([rule.trigger, rule.offsetMinutes], ["due", -15]);
  assert.deepEqual(rule.steps.map(step => step.confirm), [true, true]);
  assert.deepEqual([rule.steps[1].via, rule.steps[1].app, rule.steps[1].url], ["chrome", "新成员", "https://other.feishu.cn/wiki/demo"]);
  assert.deepEqual(f.rules, [original, rule]);
  assert.deepEqual(f.materialReads, []);
  assert.deepEqual([f.starts, f.decisions, f.pluginWrites, f.saves, f.proposals, f.requests], [[], [], [], [], [], []]);

  await button("导入模板").click();
  await input.fill(description);
  await fits("import-description");
  await describe.click();
  assert.equal(await modal.getByLabel("描述自动化需求").inputValue(), description);
  assert.equal(await modal.getByLabel("仅后台操作").isChecked(), true);
  const after = await data();
  assert.deepEqual(after.writes, f.writes);
  assert.deepEqual([after.starts, after.proposals, after.requests], [[], [], []]);
}
