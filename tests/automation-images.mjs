import assert from "node:assert/strict";

const unsupported = "当前模型不支持图片识别，请删除图片后继续。";
const unverified = "未能确认模型已读取图片，请删除图片后继续，或更换支持识图的模型。";
const wiki = "https://team.feishu.cn/wiki/orders";
const prompt = wiki + " 查找「A-102」，把「状态」改为「已完成」";

// Use an in-memory JPEG so the test can check both decoding and PNG normalization.
async function tableImage(page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 260;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e1f4e5";
    ctx.fillRect(0, 0, 260, 80);
    ctx.fillStyle = "#112820";
    ctx.font = "20px sans-serif";
    ctx.fillText("编号             状态", 12, 27);
    ctx.fillText("A-102          待处理", 12, 61);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
}

export async function exerciseAutomationImages(page, modal, button, fits) {
  const input = modal.getByLabel("描述自动化需求");
  const file = modal.locator('.composer input[type="file"]');
  const photo = modal.getByAltText("参考图片", { exact: true });
  const remove = button("删除图片");
  const local = button("本机解析");
  const ask = button("AI 生成");
  const confirm = button("确认发送并起草");
  const alert = modal.getByRole("alert");
  const blocked = alert.filter({ hasText:unsupported });
  const data = () => page.evaluate(() => window.automationFixture);
  const jpeg = await tableImage(page);
  const open = async supported => {
    await page.evaluate(({ supported, wiki }) => {
      window.todoFixture.credential = true;
      Object.assign(window.todoFixture.aiConfig, {
        enabled:true, provider:"compatible", profileName:"测试服务", model:supported ? "mock-vision" : "mock-text",
      });
      const f = window.automationFixture;
      f.plugins.feishu = true;
      f.imageSupported = supported;
      f.proposal = { name:"更新状态", trigger:"manual", offsetMinutes:0, steps:[
        { kind:"feishuSetCell", app:"", target:"A-102", field:"状态", text:"已完成", via:"chrome", url:wiki, confirm:true },
      ] };
    }, { supported, wiki });
    await button("任务操作：BMS 联调").click();
    await button("自定义操作…").click();
    await input.fill(prompt);
  };
  const paste = async () => {
    const intercepted = await input.evaluate((el, encoded) => {
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      const clipboard = new DataTransfer();
      clipboard.items.add(new File([bytes], "private-name.jpg", { type:"image/jpeg" }));
      clipboard.setData("text/plain", "不能用剪贴板文字替换草稿");
      return !el.dispatchEvent(new ClipboardEvent("paste", { bubbles:true, cancelable:true, clipboardData:clipboard }));
    }, jpeg);
    assert.equal(intercepted, true);
    await photo.waitFor();
    assert.equal(await input.inputValue(), prompt);
  };
  async function checkBlocked(count, expected = unsupported) {
    await alert.filter({ hasText:expected }).waitFor();
    await page.clock.fastForward(1500);
    assert.equal(await input.inputValue(), prompt);
    assert.ok(await photo.isVisible());
    assert.ok(await remove.isEnabled());
    assert.ok(await confirm.isDisabled());
    assert.ok(await local.isDisabled());
    await input.evaluate(el => el.form.requestSubmit());
    await page.clock.fastForward(1500);
    assert.equal(await modal.locator(".preview-step").count(), 0);
    const f = await data();
    assert.equal(f.proposals.length, count);
    assert.deepEqual([f.parses, f.starts, f.writes, f.decisions, f.preflights], [[], [], [], [], []]);
  }

  await open(false);
  const chooser = page.waitForEvent("filechooser");
  await button("添加图片").click();
  await (await chooser).setFiles({ name:"private-name.jpg", mimeType:"image/jpeg", buffer:Buffer.from(jpeg,"base64") });
  await photo.waitFor();
  assert.ok(await button("手动编排").isDisabled());
  assert.equal((await data()).aiSettingsReads, 0);
  await ask.press("Enter");
  await checkBlocked(0);
  const [check] = (await data()).imageChecks;
  assert.deepEqual(Object.keys(check), ["config"]);
  assert.equal(check.config.model, "mock-text");
  await fits("image-unsupported");
  await remove.click();
  await blocked.waitFor({state:"hidden"});
  assert.equal(await input.inputValue(), prompt);
  assert.equal(await photo.count(), 0);
  assert.ok(await local.isEnabled());
  assert.equal((await data()).proposals.length, 0);
  await confirm.click();
  await modal.locator(".preview-step").waitFor();
  const [textOnly] = (await data()).proposals;
  assert.equal(textOnly.prompt, prompt);
  assert.equal(Object.hasOwn(textOnly, "image"), false);

  await page.reload();
  await open(true);
  await file.setInputFiles({ name:"bad.png", mimeType:"image/png", buffer:Buffer.from("invalid PNG") });
  await alert.waitFor();
  assert.equal(await photo.count(), 0);
  assert.equal(await input.inputValue(), prompt);
  const oversized = Buffer.from("89504e470d0a1a0a0000000d494844520000200000002000", "hex");
  await file.setInputFiles({ name:"oversized.png", mimeType:"image/png", buffer:oversized });
  await alert.filter({ hasText:/分辨率/ }).waitFor();
  assert.equal(await photo.count(), 0);
  assert.equal((await data()).aiSettingsReads, 0);
  await paste();
  await alert.waitFor({state:"hidden"});
  const preview = await photo.getAttribute("src");
  assert.match(preview, /^data:image\/png;base64,iVBOR/);
  await button("暂存草稿").click();
  await button("恢复草稿").click();
  await photo.waitFor();
  assert.equal(await photo.getAttribute("src"), preview);
  assert.equal(await input.inputValue(), prompt);
  assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("data:image/")), false);

  // A late capability response cannot authorize sending after a model change.
  await page.evaluate(() => Object.assign(window.automationFixture, { holdImageCheck:true, imageSupported:false }));
  await ask.click();
  await page.waitForFunction(() => !!window.automationFixture.releaseImageCheck);
  await page.evaluate(() => {
    const f = window.automationFixture;
    Object.assign(f, { holdImageCheck:false, imageSupported:true });
    window.todoFixture.aiConfig.model = "other-vision";
    window.todoFixture.aiConfig.revision++;
    window.dispatchEvent(new Event("smart-prefs-changed"));
    f.releaseImageCheck();
  });
  await ask.waitFor();
  assert.equal(await blocked.count(), 0);
  assert.equal(await photo.getAttribute("src"), preview);
  await ask.click();
  await modal.getByText(/1 张图片/).waitFor();
  await modal.getByText(/可能产生费用/).waitFor();
  assert.equal((await data()).proposals.length, 0);
  await confirm.click({ trial:true });
  await fits("image-consent");
  await page.evaluate(error => window.automationFixture.imageError = error, unsupported);
  await confirm.click();
  await checkBlocked(1);
  const [rejected] = (await data()).proposals;
  assert.equal(rejected.config.model, "other-vision");
  assert.equal(rejected.prompt, prompt);
  assert.equal(rejected.image, preview);
  assert.ok(!JSON.stringify(rejected).includes("private-name.jpg"));

  // Parking remounts the composer. It must preserve the refusal for this
  // image/model pair, but never restore approval or silently retry.
  const reads = (await data()).aiSettingsReads;
  await button("暂存草稿").click();
  await button("恢复草稿").click();
  await photo.waitFor();
  assert.equal(await photo.getAttribute("src"), preview);
  assert.equal((await data()).aiSettingsReads, reads);
  assert.equal(await confirm.count(), 0);
  await ask.click();
  await checkBlocked(1);
  await button("取消 AI").click();
  assert.ok(await button("手动编排").isDisabled());
  await ask.click();
  await checkBlocked(1);
  await fits("image-restored-refusal");
  await remove.click();
  await blocked.waitFor({state:"hidden"});
  await page.clock.fastForward(700);
  assert.equal((await data()).proposals.length, 1);
  assert.equal(await input.inputValue(), prompt);
  await fits("image-removed");
  await confirm.click();
  await modal.locator(".preview-step").waitFor();
  const retried = (await data()).proposals;
  assert.equal(retried.length, 2);
  assert.equal(Object.hasOwn(retried[1], "image"), false);
  assert.equal(retried[1].prompt, prompt);
  assert.notEqual(retried[1].requestId, rejected.requestId);

  // A compatible service may silently omit images. The native verifier
  // must be able to veto an otherwise plausible proposal.
  await page.reload();
  await open(true);
  await paste();
  await input.fill(wiki);
  assert.equal(await button("修改单元格").count(), 0);
  await input.fill(prompt);
  await page.evaluate(error => window.automationFixture.imageError = error, unverified);
  await ask.click();
  await confirm.click();
  await checkBlocked(1, unverified);
  await button("取消 AI").click();
  await ask.click();
  await checkBlocked(1, unverified);
  await remove.click();
  await alert.waitFor({ state:"hidden" });
  await input.fill(wiki);
  // A plain URL produces an openUrl action. It must be refused before opting in.
  await local.click();
  await alert.filter({ hasText:/仅后台/ }).waitFor();
  assert.equal(await modal.locator(".preview-step").count(), 0);
  await modal.getByRole("checkbox", { name:"仅后台操作", exact:true }).uncheck();
  await local.click();
  await modal.locator(".preview-step").getByText(wiki).waitFor();
  const localAfterError = await data();
  assert.deepEqual(localAfterError.parses, [{ prompt:wiki, backgroundOnly:true }, { prompt:wiki, backgroundOnly:false }]);
  assert.equal(localAfterError.proposals.length, 1);

  // Removing the screenshot during the capability check must not let a
  // stale rejection block text or trigger an automatic text-only request.
  await page.reload();
  await open(false);
  const webp = await page.evaluate(() => {
    const sheet = document.createElement("canvas");
    sheet.width = 3072;
    sheet.height = 360;
    const ctx = sheet.getContext("2d");
    ctx.fillStyle = "rgba(32,64,100,.5)";
    ctx.fillRect(0, 0, 200, 200);
    return sheet.toDataURL("image/webp").split(",")[1];
  });
  await file.setInputFiles({ name:"table.webp", mimeType:"image/webp", buffer:Buffer.from(webp,"base64") });
  await photo.waitFor();
  await photo.evaluate(image => image.decode());
  assert.deepEqual(await photo.evaluate(image => [image.naturalWidth, image.naturalHeight]), [2048, 240]);
  await page.evaluate(() => window.automationFixture.holdImageCheck = true);
  await ask.click();
  await page.waitForFunction(() => !!window.automationFixture.releaseImageCheck);
  await remove.click();
  await page.evaluate(() => window.automationFixture.releaseImageCheck());
  await page.clock.fastForward(700);
  assert.ok(await local.isEnabled());
  assert.equal(await blocked.count(), 0);
  assert.equal((await data()).proposals.length, 0);
  assert.equal(await input.inputValue(), prompt);

  await page.reload();
  await open(true);
  await paste();
  await ask.click();
  await confirm.click({ trial:true });
  await confirm.evaluate(el => { el.click(); el.click(); });
  await modal.getByText("查找内容「A-102」 · 完整匹配").waitFor();
  const f = await data();
  assert.equal(f.proposals.length, 1);
  assert.ok(f.proposals[0].approved);
  assert.equal(f.proposals[0].backgroundOnly, true);
  assert.equal(f.proposals[0].image, preview);
  assert.deepEqual([f.parses, f.starts, f.writes, f.decisions], [[], [], [], []]);
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const saved = await data();
  assert.equal(saved.writes.length, 1);
  assert.equal(JSON.stringify(saved.writes).includes("data:image/"), false);
  assert.deepEqual(saved.starts, []);
}
