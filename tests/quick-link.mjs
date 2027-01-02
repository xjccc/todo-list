import assert from "node:assert/strict";

function installLinkAdapter() {
  Object.defineProperty(navigator, "platform", { value: "MacIntel" });
  const state = window.quickFixture;
  const saved = window.__TAURI_INTERNALS__.invoke;
  state.links = { reads: [], opens: [], ai: [] };
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === "read_smart_prefs") return { mode:"ai", ready:true, autoSend:true, providerLabel:"模拟服务",
      revision:4, profileRevision:5 };
    if (cmd === "recognize_entry") {
      state.links.ai.push(args);
      return {title:"核对资料", dueDate:"2027-01-08", dueTime:"09:30"};
    }
    if (cmd === "open_task_link") { state.links.opens.push(args.url); return; }
    if (cmd !== "quick_link_preview") return saved(cmd, args);
    state.links.reads.push(args);
    if (args.url.includes("digest.")) return {
      viaProxy:true, title:"", description:"本周展览正在预约", text:"", author:"", status:"", price:"", icon:"", image:""
    };
    if (args.url.includes("slow.")) await new Promise(resolve => { state.releaseLink = resolve; });
    if (args.url.includes("private.") && args.via === "public") throw "公开网页暂不可读";
    return {
      viaProxy:args.via === "public" ? false : undefined,
      title:args.url.includes("slow.") ? "迟到的标题" : "本周项目资料",
      description:"请在下周五前核对资料，附上完整需求和上线安排。", text:"提交前联系项目负责人复核。",
      status:"待处理", author:"负责人 @example", price:"", image:"", icon:""
    };
  };
}

export async function checkQuickLink(browser, base, fixture, width) {
  const page = await browser.newPage({viewport:{width,height:366},colorScheme:width===320?"dark":"light"});
  page.setDefaultTimeout(8000);
  await page.addInitScript({content:`(${fixture.toString()})(); (${installLinkAdapter.toString()})();`});
  await page.goto(base);
  const input = page.getByRole("combobox");
  const button = name => page.getByRole("button",{name,exact:true});
  const state = () => page.evaluate(() => window.quickFixture.links);
  const title = page.getByLabel("网页待办标题");
  async function cancelBatch() {
    await input.focus();
    await input.evaluate(el => {
      const data = new DataTransfer();
      data.setData("text/plain", "第一项\n第二项");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const dialog = page.getByRole("dialog", { name: "批量添加" });
    await dialog.getByRole("button", { name: "取消" }).click();
    assert.ok(await input.evaluate(el => el === document.activeElement));
  }
  const host = "report-planning.engineering.weekly-project.example.org";
  const url = "https://" + host;
  const handoff = value => page.evaluate(raw => window.quickFixture.onLink.onmessage(raw), value);
  const bug = "https://devops.aliyun.com/projex/project/example/bug/BMS-1";
  await handoff({link:url});
  await handoff("https://devops.aliyun.com/projex/project/example/bug/BMS-1?x=1");
  assert.equal(await input.inputValue(), "");
  await handoff(bug);
  await button("读取云效缺陷").waitFor();
  await handoff(url);
  await page.getByText(/已保留当前输入/).waitFor();
  assert.equal(await input.inputValue(), bug);
  await input.fill("https：／／slow." + host);
  await button("修正网址").waitFor();
  assert.ok(await page.locator(".link-hint span").evaluate(el => el.scrollWidth <= el.clientWidth),
    "修正网址时域名应可换行查看");
  await page.waitForTimeout(900);
  assert.deepEqual([(await state()).ai, (await state()).reads], [[], []]);
  await button("修正网址").click();
  assert.equal(await input.inputValue(), "https://slow." + host);
  await page.waitForFunction(() => window.quickFixture.releaseLink !== undefined);
  await input.press("Enter");
  await input.fill("");
  await handoff(url);
  await title.waitFor();
  await page.evaluate(() => window.quickFixture.releaseLink());
  await page.waitForTimeout(320);
  assert.equal(await title.inputValue(), "本周项目资料");
  assert.equal(await page.locator(".source").innerText(), "公开直连");
  assert.equal(await page.evaluate(() => window.quickFixture.calls.length), 0);
  assert.deepEqual((await state()).reads.at(-1), {url,via:"public"});
  assert.deepEqual((await state()).ai, []);
  assert.equal(await page.locator(".quick").evaluate(el => el.scrollWidth > el.clientWidth), false);
  assert.ok(await button("添加待办").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  const date = page.getByLabel("网页待办截止日期");
  const time = page.getByLabel("网页待办截止时间");
  await button("设置截止日期").click();
  const height = await page.evaluate(() => window.quickFixture.expands.at(-1).contentHeight);
  await page.setViewportSize({width,height});
  const hostname = page.locator(".link-card header strong");
  assert.equal(await hostname.innerText(), host);
  assert.ok(await hostname.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    "网页来源应展示完整域名");
  for (const item of [hostname, date, time, button("AI 提取"), button("添加待办")]) {
    assert.ok(await item.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2));
    }), "实际展开高度下域名、日期和操作均可见");
  }
  if (process.env.TODO_QUICK_SCREENSHOT) await page.screenshot({
    path:process.env.TODO_QUICK_SCREENSHOT.replace(".png", "-link-preview-" + width + ".png"),
  });
  await page.setViewportSize({width,height:366});
  await date.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await date.evaluate(el => el.validity.badInput), true);
  await button("添加待办").click();
  await page.getByText("请补全或清空截止日期和时间").waitFor();
  assert.equal(await page.evaluate(() => window.quickFixture.calls.length),0);
  await date.fill("2027-01-06");
  await time.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await time.evaluate(el => el.validity.badInput), true);
  await button("添加待办").click();
  assert.equal(await page.evaluate(() => window.quickFixture.calls.length),0);
  await time.fill("13:30");
  await title.fill("复核网页资料");
  await cancelBatch();
  assert.equal(await input.inputValue(), url);
  assert.equal(await title.inputValue(), "复核网页资料");
  assert.equal(await date.inputValue(), "2027-01-06");
  assert.equal(await time.inputValue(), "13:30");
  assert.equal((await state()).reads.length, 2, "取消批量粘贴不应重新读取网页");
  assert.equal(await page.evaluate(() => window.quickFixture.calls.length), 0);
  await button("打开网页").click();
  assert.deepEqual((await state()).opens, [url]);
  await button("AI 提取").click();
  await page.getByLabel("待发送的网页节选").waitFor();
  await page.keyboard.press("Escape");
  await title.waitFor();
  assert.deepEqual((await state()).ai, []);
  await button("AI 提取").click();
  await page.getByLabel("待发送的网页节选").fill("只发送\n这段正文");
  await cancelBatch();
  assert.equal(await page.getByLabel("待发送的网页节选").inputValue(), "只发送\n这段正文");
  assert.deepEqual((await state()).ai, []);
  await button("确认发送并提取").click();
  await title.waitFor();
  const ai = (await state()).ai;
  assert.equal(ai.length,1);
  assert.equal(ai[0].text,"只发送 这段正文");
  assert.equal(ai[0].approved,true);
  assert.equal(ai[0].profileRevision,5);
  assert.equal(await title.inputValue(),"核对资料");
  await button("添加待办").click();
  await page.waitForFunction(() => window.quickFixture.hidden === 1);
  const task = await page.evaluate(() => window.quickFixture.tasks[0]);
  assert.equal(task.title,"核对资料  " + url);
  assert.equal(task.dueDate,"2027-01-08");
  assert.equal(task.dueTime,"09:30");
  await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
  const signed = "https://private.example.org/doc?view=1#top";
  await input.fill(signed);
  await page.waitForTimeout(850);
  assert.equal((await state()).reads.length,2);
  await button("读取网页").click();
  await page.getByText("公开网页暂不可读").waitFor();
  await button("从 Chrome 读取").click();
  assert.equal((await state()).reads.length,3);
  await page.evaluate(() => { window.quickFixture.settingsFailed = true; });
  await button("打开自动化设置").click();
  await page.getByText(/请手动打开系统设置/).waitFor();
  assert.equal(await page.evaluate(() => window.quickFixture.settings),1);
  assert.equal((await state()).reads.length,3);
  assert.equal(await input.inputValue(),signed);
  await page.evaluate(() => { window.quickFixture.holdCheck = true; });
  await button("检测权限").click({trial:true});
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    Object.defineProperty(document,"hasFocus",{value:()=>false,configurable:true});
  });
  await button("确认读取").click();
  assert.equal((await state()).reads.length,3,"回焦时仍不能启动网页读取");
  await button("检测权限").click();
  await page.getByText(/正在检测自动化/).waitFor();
  await page.evaluate(() => {
    delete document.hasFocus;
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForTimeout(650);
  assert.ok(await button("确认读取").isDisabled());
  await page.keyboard.press("Escape");
  await button("从 Chrome 读取").waitFor();
  assert.equal(await input.inputValue(),signed);
  await button("从 Chrome 读取").click();
  await page.evaluate(() => {
    window.quickFixture.holdCheck = false;
    window.quickFixture.finishCheck();
  });
  assert.equal(await page.getByText(/系统自动化可用/).count(),0,"离开后忽略旧检测结果");
  await button("检测权限").click({trial:true});
  await button("检测权限").evaluate(el => el.click());
  assert.equal(await page.evaluate(() => window.quickFixture.checks),1,"合成点击不能检测权限");
  await button("检测权限").press("Space");
  await page.getByText(/系统自动化可用/).waitFor();
  assert.equal((await state()).reads.length,3,"检测窗口权限不应执行网页脚本");
  assert.equal(await page.evaluate(() => window.quickFixture.checks),2);
  assert.equal(await page.locator(".quick").evaluate(el=>el.scrollWidth>el.clientWidth || el.scrollHeight>el.clientHeight),false);
  await button("确认读取").click();
  await title.waitFor();
  assert.deepEqual((await state()).reads.at(-1),{url:signed,via:"chrome"});
  assert.equal(await page.locator(".source").innerText(),"Chrome");
  assert.equal((await state()).ai.length,1);
  await button("仅添加链接").click();
  await page.waitForFunction(() => window.quickFixture.hidden === 2);
  assert.equal(await page.evaluate(() => window.quickFixture.tasks[1].title), signed);
  assert.equal(await page.evaluate(() => window.quickFixture.calls.length),2);
  await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
  await input.fill("https://digest.example.org");
  await page.getByText("本周展览正在预约").waitFor();
  await page.getByText(/暂用域名/).waitFor();
  assert.equal(await title.inputValue(), "digest.example.org");
  assert.equal(await page.locator(".source").innerText(), "系统代理");
  await title.fill("预约展览");
  assert.equal(await page.getByText(/暂用域名/).count(), 0);
  await button("AI 提取").click();
  const excerpt = page.getByLabel("待发送的网页节选");
  await excerpt.waitFor();
  assert.equal(await excerpt.inputValue(), "本周展览正在预约");
  const send = button("确认发送并提取");
  await send.click({trial:true});
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await send.click({delay:700});
  assert.equal((await state()).ai.length,1,"回焦时即使长按也不能发送 AI 请求");
  await page.keyboard.press("Escape");
  await title.waitFor();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await button("仅添加链接").click();
  assert.equal(await page.evaluate(() => window.quickFixture.calls.length),2,"回焦点击不写入待办");

  await page.close();
  console.log("PASS: isolated link preview, source retention, AI and Chrome approval", width);
}
