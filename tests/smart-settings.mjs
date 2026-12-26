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
  state.smartWrites = [];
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
    if (cmd === "read_smart_settings") {
      const { profileName, model, enabled, revision } = state.aiConfig;
      const data = structuredClone(settings);
      data.providerLabel = profileName + " · " + model;
      data.ready = enabled;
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
    await button("更多设置").click();
    await button("应用设置").click();
    await button("AI 助手").click();
    await button("仅本地").waitFor();
    assert.equal(await button("仅本地").getAttribute("aria-pressed"), "true");
    await button("智能混合").click();
    const autoSend = input("允许自动发送当前输入");
    assert.ok(!await autoSend.isChecked());
    await autoSend.check();
    assert.equal(await input("每日请求上限（次）").inputValue(), "30");
    await app.getByText("识别内容与提示词").click();
    await input("智能录入提示词").fill("下班按17点");
    await input("拆分准备清单").uncheck();
    await input("启动时推荐今日三件事").check();
    await input("学习我的提醒时间").check();
    await button("智能混合").evaluate(el => el.scrollIntoView({block:"start"}));
    await shot("mode");
    assert.ok(await app.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await page.getByLabel("模型名称").isDisabled());
    await button("关闭").click();
    await button("继续编辑").click();
    await input("每日费用预算（元）").fill("1.23");
    await button("保存识别设置").click();
    await app.getByText(/请填写每千 Token/).waitFor();
    assert.equal(await page.evaluate(() => window.todoFixture.smartWrites.length), 0);
    await input("每千 Token 单价（元）").fill("0.025");
    await page.evaluate(() => { window.todoFixture.rejectSmart = true; });
    await button("保存识别设置").click();
    await app.getByText("识别设置已更改").waitFor();
    assert.equal(await input("智能录入提示词").inputValue(), "下班按17点");
    await page.evaluate(() => { window.todoFixture.rejectSmart = false; });
    await button("保存识别设置").click();
    await app.getByText("已保存智能识别设置").waitFor();
    const [saved] = await page.evaluate(() => window.todoFixture.smartWrites);
    assert.deepEqual(saved.limits, { maxCalls:30,rateMilli:25,budgetFen:123 });
    assert.ok(saved.autoSend && saved.learn && saved.dailyPlan && !saved.features.checklist);
    await app.getByText("今日 AI 用量").evaluate(el => el.scrollIntoView({block:"start"}));
    await shot("usage");
    await button("AI 优先").click();
    assert.ok(!await autoSend.isChecked(), "switching modes does not reauthorize automation");
    await app.getByRole("button", { name:"还原", exact:true }).click();
    assert.ok(await autoSend.isChecked());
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
    await app.getByText(/DeepSeek · synthetic/).waitFor();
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
