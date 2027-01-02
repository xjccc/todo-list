import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";

function installSettings() {
  const api = window.__TAURI_INTERNALS__;
  const invoke = api.invoke;
  const state = window.todoFixture;
  state.credential = true;
  state.aiConfig.enabled = true;
  state.aiConfig.model = "synthetic";
  state.providerReads = 0;
  state.smartReads = [];
  state.smartWrites = [];
  state.writes = [];
  const settings = {
    policy: {
      mode: "local", autoSend: false, learn: false, dailyPlan: false, revision: 0, profileRevision: 0, prompt: "",
      limits: { maxCalls: 0, rateMilli: 0, budgetFen: 0 },
      features: { title: true, icon: true, hint: true, checklist: true, lead: true, schedule: true },
    },
    day: "2026-12-26", providerLabel: "DeepSeek · synthetic", ready: true,
    usage: { calls: 7, tokens: 1024, estimatedCalls: 1, costMicro: 25200, unpricedCalls: 0 },
  };
  api.invoke = async (cmd, args) => {
    if (cmd === "read_ai_settings") state.providerReads++;
    if (["save_ai_settings", "save_ai_key", "save_smart_settings"].includes(cmd)) state.writes.push(cmd);
    if (cmd === "read_smart_settings") {
      const { profileName, model, enabled, revision } = state.aiConfig;
      const data = structuredClone(settings);
      state.smartReads.push(revision);
      if (state.delayRead === revision) await new Promise(resolve => state.finishRead = resolve);
      data.providerLabel = profileName + " · " + model;
      data.ready = enabled;
      if (state.staleSmart) data.policy.revision++;
      if (revision !== data.policy.profileRevision) {
        data.policy.autoSend = false;
        data.policy.prompt = "";
        data.policy.profileRevision = revision;
      }
      return data;
    }
    if (cmd === "save_smart_settings") {
      if (state.rejectSmart) throw "识别设置已更改";
      const policy = structuredClone(args.policy);
      if (state.delaySmart) await new Promise(resolve => state.resume = resolve);
      if (policy.revision !== settings.policy.revision || policy.profileRevision !== state.aiConfig.revision)
        throw "识别版本无效";
      state.smartWrites.push(policy);
      settings.policy = { ...policy, revision: policy.revision + 1 };
      return structuredClone(settings);
    }
    return invoke(cmd, args);
  };
}

const server = await createServer({server:{host:"127.0.0.1",port:0,strictPort:false},logLevel:"error"});
let browser;
try {
  await server.listen();
  browser = await chromium.launch(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {});
  for (const [width, colorScheme] of [[320,"dark"], [360,"light"]]) {
    const page = await browser.newPage({ viewport:{width,height:460}, colorScheme, timezoneId:"Asia/Shanghai" });
    const button = name => page.getByRole("button", { name, exact:true });
    const app = page.getByRole("region", { name: "智能识别设置" });
    const input = name => app.getByLabel(name, { exact:true });
    const shot = async suffix => {
      if (process.env.TODO_SHOTS) await page.screenshot({ path:process.env.TODO_SHOTS + "/smart-settings-" + colorScheme + "-" + suffix + ".png" });
    };
    page.setDefaultTimeout(6500);
    await page.addInitScript({content:"(" + installDesktopFixture.toString() + ")([]);(" + installSettings.toString() + ")()"});
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("本机保存 · 无需联网", {exact:true}).waitFor({state:"attached"});
    const providerReads = () => page.evaluate(() => window.todoFixture.providerReads);
    await button("更多设置").click();
    await button("应用设置").click();
    await button("关于").waitFor();
    assert.equal(await providerReads(), 0, "display settings must not request credentials");
    await button("关于").click();
    await page.getByRole("heading", { name:"备份与恢复" }).waitFor();
    assert.equal(await providerReads(), 0, "checking the version must not request credentials");
    await button("AI 助手").click();
    await button("仅本地").waitFor();
    assert.equal(await providerReads(), 1);
    assert.equal(await button("仅本地").getAttribute("aria-pressed"), "true");
    await button("智能混合").click();
    const autoSend = input("允许自动发送当前输入");
    assert.ok(!await autoSend.isChecked());
    await autoSend.check();
    assert.equal(await input("每日请求上限（次）").inputValue(), "30");
    await app.getByText("识别内容与提示词").click();
    await input("智能录入提示词").fill("下班按17点");
    await button("外观与窗口").click();
    await button("AI 助手").click();
    assert.equal(await input("智能录入提示词").inputValue(), "下班按17点");
    assert.equal(await providerReads(), 1, "returning to an AI draft must not reread credentials");
    await input("拆分准备清单").uncheck();
    await input("启动时推荐今日三件事").check();
    await input("学习我的提醒时间").check();
    await button("智能混合").evaluate(el => el.scrollIntoView({block:"start"}));
    await shot("mode");
    assert.ok(await app.evaluate(el => el.scrollWidth <= el.clientWidth));
    const model = page.getByLabel("模型名称");
    const key = page.getByLabel("新 API Key");
    const save = button("保存 AI 设置");
    const cancel = button("取消未保存修改");
    const writes = () => page.evaluate(() => window.todoFixture.writes);
    assert.ok(await model.isEditable());
    assert.ok(await save.isEnabled());
    assert.equal(await button("保存识别设置").count(), 0);
    assert.ok(await button("新增服务商").isDisabled());
    await button("关闭").click();
    await button("继续编辑").click();
    await input("每日费用预算（元）").fill("1.23");
    await save.click();
    await page.getByText(/请填写每千 Token/).waitFor();
    assert.equal(await page.evaluate(() => window.todoFixture.smartWrites.length), 0);
    await input("每千 Token 单价（元）").fill("0.025");
    await page.evaluate(() => { window.todoFixture.rejectSmart = true; });
    await save.click();
    await page.getByText("识别设置已更改").waitFor();
    assert.equal(await input("智能录入提示词").inputValue(), "下班按17点");
    await page.evaluate(() => { window.todoFixture.rejectSmart = false; });
    await save.click();
    await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
    const [saved] = await page.evaluate(() => window.todoFixture.smartWrites);
    assert.deepEqual(saved.limits, { maxCalls:30,rateMilli:25,budgetFen:123 });
    assert.ok(saved.autoSend && saved.learn && saved.dailyPlan && !saved.features.checklist);
    await app.getByText("今日 AI 用量").evaluate(el => el.scrollIntoView({block:"start"}));
    await shot("usage");
    await button("AI 优先").click();
    assert.ok(!await autoSend.isChecked(), "switching modes does not reauthorize automation");
    await model.fill("canceled");
    await key.fill("temporary");
    await cancel.click();
    assert.ok(await autoSend.isChecked());
    assert.equal(await model.inputValue(), "synthetic");
    assert.equal(await key.inputValue(), "");
    assert.equal(await input("智能录入提示词").inputValue(), "下班按17点");
    assert.deepEqual(await writes(), ["save_smart_settings","save_smart_settings"]);

    const enabled = page.getByLabel("启用此服务商");
    await enabled.uncheck();
    await enabled.check();
    assert.ok(await autoSend.isChecked());
    assert.ok(await save.isDisabled());
    await key.fill("temporary");
    await key.fill("");
    assert.ok(await autoSend.isChecked());
    assert.equal(await input("智能录入提示词").inputValue(), "下班按17点");
    assert.ok(await save.isDisabled());
    await input("智能录入提示词").fill("临时提示");
    await model.fill("temporary");
    await model.fill("synthetic");
    assert.equal(await input("智能录入提示词").inputValue(), "临时提示");
    await cancel.click();

    // Changing a provider or key must not silently move old auto-send consent.
    await model.fill("reviewed-model");
    assert.ok(!await autoSend.isChecked());
    assert.equal(await input("智能录入提示词").inputValue(), "");
    await autoSend.check();
    await key.fill("new-key");
    assert.ok(!await autoSend.isChecked());
    await input("每日请求上限（次）").fill("12");
    await input("每千 Token 单价（元）").fill("0");
    await save.click();
    await page.getByText(/请填写每千 Token/).waitFor();
    assert.equal((await writes()).length, 2, "validate all sections before the first write");
    await input("每千 Token 单价（元）").fill("0.029");
    await autoSend.check();
    await input("智能录入提示词").fill("使用新配置");
    await page.evaluate(() => { window.todoFixture.staleSmart = true; });
    await save.click();
    await page.getByText(/服务商或识别设置已变更/).waitFor();
    assert.equal((await writes()).length, 2, "a known stale policy blocks all writes");
    await page.evaluate(() => {
      window.todoFixture.staleSmart = false;
      window.todoFixture.delaySmart = true;
    });
    await save.click();
    await page.waitForFunction(() => !!window.todoFixture.resume);
    assert.ok(await save.isDisabled());
    assert.ok(await cancel.isDisabled());
    assert.ok(await model.isDisabled());
    assert.ok(await input("每日请求上限（次）").isDisabled());
    await page.evaluate(() => {
      window.todoFixture.delaySmart = false;
      window.todoFixture.resume();
    });
    await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
    const combined = await page.evaluate(() => window.todoFixture.smartWrites.at(-1));
    assert.deepEqual((await writes()).slice(2), ["save_ai_settings","save_ai_key","save_smart_settings"]);
    assert.equal(combined.profileRevision, 2);
    assert.equal(combined.prompt, "使用新配置");
    assert.equal(combined.autoSend, true);
    assert.equal(combined.limits.maxCalls, 12);
    assert.ok(!JSON.stringify(combined).includes("new-key"));
    assert.ok(await save.isDisabled());
    await page.getByText(/预留值不代表实际扣费/).waitFor();

    // Mixed provider/key saves load the policy for the final revision only.
    await page.evaluate(() => {
      window.todoFixture.smartReads = [];
      window.todoFixture.delayRead = 2;
    });
    await button("刷新用量").click();
    await page.waitForFunction(() => !!window.todoFixture.finishRead);
    await model.fill("model-key-pair");
    await key.fill("paired-key");
    await save.click();
    await page.getByText(/密钥已存入系统凭据库/).waitFor();
    await page.evaluate(() => window.todoFixture.finishRead());
    await page.getByText(/model-key-pair/).first().waitFor();
    assert.deepEqual(await page.evaluate(() => window.todoFixture.smartReads), [2,4]);
    assert.ok(!await autoSend.isChecked());
    assert.equal(await input("智能录入提示词").inputValue(), "");
    assert.ok(await save.isDisabled());
    await input("每日费用预算（元）").fill("2");
    await save.click();
    await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
    assert.equal(await page.evaluate(() => window.todoFixture.smartWrites.at(-1).profileRevision),4);
    const partialStart = (await writes()).length;

    // A partial failure must retain unsaved choices and retry only those writes.
    await model.fill("changed-model");
    await input("每日请求上限（次）").fill("15");
    await page.evaluate(() => { window.todoFixture.rejectSmart = true; });
    await save.click();
    await page.getByText(/服务商已保存，识别设置未保存/).waitFor();
    assert.equal(await model.inputValue(), "changed-model");
    assert.equal(await input("每日请求上限（次）").inputValue(), "15");
    assert.equal(await input("智能录入提示词").inputValue(), "");
    assert.ok(!await autoSend.isChecked());
    await shot("partial");
    await page.evaluate(() => { window.todoFixture.rejectSmart = false; });
    await save.click();
    await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
    assert.deepEqual((await writes()).slice(partialStart), ["save_ai_settings","save_smart_settings","save_smart_settings"]);
    const retry = await page.evaluate(() => window.todoFixture.smartWrites.at(-1));
    assert.equal(retry.profileRevision, 5);
    assert.equal(retry.autoSend, false);
    assert.equal(retry.prompt, "");

    await key.fill("bad-key");
    await autoSend.check();
    await input("学习我的提醒时间").uncheck();
    await page.evaluate(() => { window.todoFixture.failKeySave = true; });
    await save.click();
    await page.getByText(/密钥保存出错.*识别设置未保存/).waitFor();
    assert.equal(await key.inputValue(), "");
    assert.ok(!await input("学习我的提醒时间").isChecked());
    assert.ok(!await autoSend.isChecked());
    assert.equal((await writes()).at(-1), "save_ai_key");
    await page.evaluate(() => { window.todoFixture.failKeySave = false; });
    await cancel.click();
    await page.getByRole("button",{name:"刷新用量"}).waitFor();
    assert.ok(await input("学习我的提醒时间").isChecked());
    await button("新增服务商").click();
    await page.getByRole("combobox", { name:"快速选用接口" }).click();
    await page.getByRole("option", { name:"硅基流动" }).click();
    await page.getByLabel("模型名称").fill("synthetic-2");
    await button("保存新服务商（默认关闭）").click();
    await app.getByText(/硅基流动 · synthetic-2/).waitFor();
    assert.ok(!await autoSend.isChecked());
    assert.ok(await autoSend.isDisabled());
    await page.getByRole("combobox", { name:"当前服务商" }).click();
    await page.getByRole("option", { name:/DeepSeek/ }).click();
    await app.getByText(/DeepSeek · changed-model/).waitFor();
    assert.ok(!await autoSend.isChecked(), "switching back to a prior provider requires fresh consent");
    assert.ok(await autoSend.isEnabled());
    await button("关闭").click();
    assert.equal(await page.evaluate(() => window.todoFixture.aiCalls.length), 0);
    await page.close();
    console.log("PASS smart entry consent, usage, budget, draft retention and no model call",width,colorScheme);
  }
} finally {
  await browser?.close();
  await server.close();
}
