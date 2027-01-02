import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";

const tasks = [{id:"local",title:"联调记录",dueDate:"2027-01-03",dueTime:"12:00",completed:false,createdOrder:1}];
function fixture(platform) {
  Object.defineProperty(navigator, "platform", {value:platform});
  const state = window.slashFixture = {calls:[], rules:[], runs:[]};
  window.todoFixture.credential = true;
  Object.assign(window.todoFixture.aiConfig, {enabled:true, model:"isolated"});
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  api.invoke = async (cmd, args) => {
    if (["automation_parse","automation_save","automation_decide","automation_start","automation_propose",
      "main_yunxiao_start","main_yunxiao_preview","quick_yunxiao_preview","read_ai_settings","recognize_entry",
      "browser_task_status","browser_task_cancel"].includes(cmd))
      state.calls.push([cmd, structuredClone(args)]);
    switch (cmd) {
      case "read_smart_prefs": return {ready:true, profileRevision:0, autoSend:true};
      case "automation_plugins": return {desktop:true, session:true, feishu:true};
      case "automation_list": return structuredClone({rules:state.rules,runs:state.runs,links:[]});
      case "automation_decide": state.runs[0].status = "approved"; return;
      case "browser_task_status": return state.runs[0].status === "approved" ? null : state.browserProgress ?? "等待网站授权";
      case "browser_task_cancel":
        if (state.runs[0].status === "approved") {
          state.runs[0].status = "running";
          throw Error("模拟取消回执丢失");
        }
        if (state.cancelRejected) return false;
        return true;
      case "automation_save": {
        if (state.lostReply) {
          state.lostReply = false;
          throw "模拟回执丢失";
        }
        state.rules = [structuredClone(args.rule)];
        state.runs = [{id:1, ruleId:args.rule.id, name:args.rule.name, taskId:"local", stepIndex:0, status:"pending",
          scheduledAt:"2027-01-02 10:00", detail:"请核对整理指令", output:""}];
        return;
      }
      case "automation_parse":
      case "automation_propose":
        if (args.prompt.includes("读取网页")) return {name:"网页整理",trigger:"manual",offsetMinutes:0,steps:[
          {kind:"browser", confirm:true, text:"", url:"https://example.org", target:"", field:"read", app:""},
          {kind:"ai", confirm:true, text:"提取待办 {{上一步.结果}}", url:"", target:"", field:"", app:""},
        ]};
        return {name:"整理测试",trigger:"manual",offsetMinutes:0,steps:[{
          kind:state.unsafe ? "openUrl" : "ai", confirm:true, text:"总结要点", url:"", target:"", field:"", app:""
        }]};
      default: return invoke(cmd, args);
    }
  };
}

const server = await createServer({cacheDir:"node_modules/.vite-slash-main",
  server:{host:"127.0.0.1",port:0,strictPort:false,hmr:false},logLevel:"error"});
let browser;
async function exercise(platform, width, height) {
  const material = platform === "MacIntel" ? "liquidGlass" : "mica";
  const page = await browser.newPage({viewport:{width,height},colorScheme:material === "mica" ? "dark" : "light"});
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  page.setDefaultTimeout(8000);
  await page.clock.install();
  await page.addInitScript({content:`
    (${installDesktopFixture.toString()})(${JSON.stringify({tasks,material})});
    (${fixture.toString()})("${platform}");`});
  const modal = page.locator("dialog.actions-center");
  const input = page.locator(".new-task > input");
  const calls = () => page.evaluate(() => window.slashFixture.calls);
  const btn = name => modal.getByRole("button",{name,exact:true});
  const bind = async () => {
    await modal.getByRole("combobox",{name:"绑定待办"}).click();
    await modal.getByRole("option",{name:"联调记录",exact:true}).click();
  };
  const fits = async (name, root) => {
    assert.ok(await root.evaluate(el => [el,...el.querySelectorAll(".panel-scroll")].every(node =>
      node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().bottom <= innerHeight)), name);
    if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/slash-"+name+"-"+width+".png"});
  };
  try {
    await page.goto(server.resolvedUrls.local[0]);
    const plans = await page.evaluate(async () => {
      const { commandDraft } = await import("/src/commandDraft.ts");
      const { prepareTemplate, newTemplate, parseTemplate } = await import("/src/templateTransfer.ts");
      const weekly = commandDraft("/周报 https://example.feishu.cn/wiki/demo").rule;
      const exported = prepareTemplate(weekly, false);
      const restored = newTemplate(exported.plan, "", "");
      const unsafe = JSON.parse(exported.content);
      unsafe.steps = [{kind:"openUrl"}];
      let refused = false;
      try { parseTemplate(JSON.stringify(unsafe)); } catch { refused = true; }
      const table = commandDraft("/填表 https://example.feishu.cn/sheets/demo").rule;
      const watch = commandDraft("/监控 日历 日程").rule;
      const standard = commandDraft("/自定义 打开网页");
      const summary = commandDraft("/整理").rule;
      return {
        protected: [weekly, restored, table, watch, summary, standard.rule, commandDraft("/云效").rule,
          commandDraft("/后台").rule, commandDraft("/浏览器").rule].every(rule =>
          rule.backgroundOnly && !rule.enabled && !rule.taskId && rule.steps.every(step => step.confirm)),
        weekly:[weekly.steps[0].source,weekly.steps[1].url,weekly.steps[1].via ?? "cli"],
        channel:table.steps[1].via ?? "cli", watch:[watch.steps[0].kind,watch.steps[0].app,watch.steps[0].target],
        custom:[!!standard.rule.backgroundOnly,standard.prompt], refused,
        variable:summary.steps[0].text.includes("{{待办.标题}}"),
      };
    });
    assert.deepEqual(plans,{
      protected:true,weekly:["week","https://example.feishu.cn/wiki/demo",platform === "MacIntel" ? "chrome" : "cli"],
      channel:"cli",watch:["appCheck","日历","日程"],custom:[true,"打开网页"],refused:true,variable:true,
    });
    const list = page.getByRole("listbox",{name:"指令推荐"});
    for (const text of ["1/2 会议", "/usr/local/bin", "https://example.org", "/周报/历史"]) {
      await input.fill(text);
      assert.equal(await list.count(), 0);
    }
    await input.fill("/");
    assert.deepEqual(await list.locator("strong").allTextContents(),
      ["/周报","/云效","/填表","/整理","/监控","/后台","/浏览器","/自定义"]);
    await input.press("ArrowUp");
    assert.equal(await page.locator(".new-task").evaluate(el => el.scrollTop), 0);
    assert.equal(await list.locator("[aria-selected=true] strong").innerText(), "/自定义");
    await input.press("Escape");
    assert.equal(await input.inputValue(), "/");
    assert.equal(await list.count(), 0);
    await input.fill("／");
    await input.dispatchEvent("keydown",{key:"Enter",isComposing:true});
    assert.equal(await modal.count(), 0);
    await fits("menu",page.locator(".new-task"));
    const mode = modal.getByRole("checkbox",{name:"仅后台操作",exact:true});
    await input.fill("/自定义 打开网页");
    await input.press("Enter");
    assert.ok(await mode.isChecked());
    await fits("custom",modal);
    await page.evaluate(() => window.slashFixture.unsafe = true);
    await btn("本机解析").click();
    await modal.getByText(/不符合仅后台要求/).waitFor();
    assert.deepEqual(await calls(), [["automation_parse",{prompt:"打开网页",backgroundOnly:true}]]);
    await mode.uncheck();
    await btn("手动编排").click();
    const firstStep = modal.getByRole("combobox",{name:"第 1 步操作"});
    assert.equal(await firstStep.getAttribute("value"),"openUrl");
    await bind();
    await modal.locator("input[type=url]").fill("https://example.org/");
    await mode.check();
    await modal.getByText(/不符合仅后台要求/).waitFor();
    assert.ok(await btn("预览操作").isDisabled());
    assert.equal(await modal.locator("input[type=url]").inputValue(), "https://example.org/");
    assert.match(await firstStep.innerText(), /打开网页/);
    await mode.uncheck();
    assert.ok(await btn("预览操作").isEnabled());
    await btn("预览操作").click();
    await modal.getByText(/已关闭仅后台操作/).waitFor();
    assert.equal(await btn("保存并排队").count(),0);
    assert.equal((await calls()).length,1);
    await page.reload();
    await input.fill("/云效");
    const url = "https://devops.aliyun.com/projex/project/example/task/T-9";
    await input.evaluate((el, url) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain",url);
      const event = new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true});
      if (el.dispatchEvent(event)) {
        el.value += url;
        el.dispatchEvent(new Event("input",{bubbles:true}));
      }
    },url);
    assert.equal(await input.inputValue(), "/云效 " + url);
    await input.press("Enter");
    await modal.locator("input[type=url]").waitFor();
    assert.equal(await modal.locator("input[type=url]").inputValue(), url);
    assert.ok(await mode.isChecked());
    assert.deepEqual(await calls(), []);
    assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 1);
    await page.reload();
    const site = "https://example.org/items";
    await input.fill("/浏览器 " + site);
    await input.press("Enter");
    assert.ok(await mode.isChecked());
    await bind();
    const action = modal.getByRole("combobox",{name:"网页操作"});
    assert.equal(await action.getAttribute("value"),"read");
    await action.click();
    await modal.getByRole("option",{name:"同站连续读取",exact:true}).click();
    const others = modal.getByLabel("其余网页地址",{exact:true});
    for (const bad of [site, "https://other.org", site+"/a?ticket=demo", site+"/{{待办.标题}}",
        [1,2,3,4].map(i=>site+i).join("\n")]) {
      await others.fill(bad);
      assert.ok(await btn("预览操作").isDisabled(), bad);
    }
    await others.fill(site+"/a\n"+site+"/b");
    assert.ok(await btn("预览操作").isEnabled());
    await btn("预览操作").click();
    await modal.getByText(/同站连续读取 · 3 页/).waitFor();
    await modal.getByText(/items\/a\s+https:\/\/example\.org\/items\/b/).waitFor();
    assert.deepEqual(await calls(),[]);
    await page.reload();
    await input.fill("/浏览器 " + site);
    await input.press("Enter");
    await bind();
    await action.click();
    await modal.getByRole("option",{name:"预填文本",exact:true}).click();
    await modal.getByLabel("控件名称",{exact:true}).fill("标题");
    const content = modal.getByLabel("预填内容",{exact:true});
    await content.fill("验证码");
    assert.ok(await btn("预览操作").isDisabled());
    await content.fill("测试草稿");
    const address = modal.getByLabel("网页地址",{exact:true});
    assert.equal(await address.inputValue(), site);
    await address.fill(site + "?access_token=fake");
    assert.ok(await btn("预览操作").isDisabled());
    await address.fill(site);
    await mode.uncheck();
    assert.ok(await btn("预览操作").isDisabled());
    await mode.check();
    await fits("browser", modal);
    await btn("预览操作").click();
    await modal.getByText(/预填文本 · 标题/).waitFor();
    await fits("browser-review", modal);
    assert.deepEqual(await calls(),[]);
    await page.clock.fastForward(800);
    await btn("保存并排队").click();
    await btn("确认后台操作").waitFor();
    const queued = await calls();
    assert.deepEqual(queued.map(row => row[0]), ["automation_save"]);
    const { backgroundOnly, steps } = queued[0][1].rule;
    const { kind, field, target, url:addressValue, text, confirm } = steps[0];
    assert.deepEqual([backgroundOnly,kind,field,target,addressValue,text,confirm],
      [true,"browser","fill","标题",site,"测试草稿",true]);
    await page.clock.fastForward(800);
    await btn("确认后台操作").click();
    await modal.getByText(/排队超过 2 分钟需重新确认/).waitFor();
    await page.clock.fastForward(800);
    await btn("取消浏览器任务").click();
    await modal.getByText(/无法确认是否取消/).waitFor();
    await modal.getByText("等待网站授权",{exact:true}).waitFor();
    await page.clock.fastForward(800);
    await page.evaluate(() => window.slashFixture.cancelRejected = true);
    await btn("取消浏览器任务").click();
    await modal.getByText(/任务状态已变化/).waitFor();
    await page.evaluate(() => window.slashFixture.cancelRejected = false);
    await page.evaluate(() => window.slashFixture.browserProgress = "已暂停，请离开任务页");
    await page.clock.fastForward(1600);
    await modal.getByText("已暂停，请离开任务页",{exact:true}).waitFor();
    await fits("browser-running", modal);
    await btn("取消浏览器任务").evaluate(el => {el.click();el.click();});
    await modal.getByText(/已请求取消/).waitFor();
    const tasks = (await calls()).filter(([cmd]) => cmd.startsWith("browser_task_"));
    assert.deepEqual(tasks.filter(([cmd]) => cmd === "browser_task_cancel"), Array(3).fill(["browser_task_cancel",{id:1}]));
    assert.ok(tasks.every(([,args]) => args.id === 1));

    await page.reload();
    await input.fill("/浏览器 https://example.org 读取网页，然后用 AI 整理「提取待办」");
    await input.press("Enter");
    await bind();
    await btn("本机解析").click();
    await modal.getByText(/这一步会向模型发送网页结果/).waitFor();
    assert.deepEqual((await calls()).map(row => row[0]), ["automation_parse"]);
    for (const privateText of ["https://example.org?access_token=fake 读取网页",
      "在 example.org 填入验证码「示例」", "读取 https://example.org/简报，草稿?ticket=example-only"]) {
      await page.reload();
      await input.fill("/浏览器 " + privateText);
      await input.press("Enter");
      await btn("AI 生成").click();
      await btn("确认发送并起草").waitFor();
      await page.clock.fastForward(800);
      await btn("确认发送并起草").click();
      await modal.getByText(/未发送至 AI/).waitFor();
      assert.deepEqual((await calls()).map(row => row[0]), ["read_ai_settings"]);
    }
    await page.reload();
    await input.fill("/整理 从联调记录中提取风险");
    await list.getByRole("option").click();
    assert.equal(await modal.getByLabel("AI 提示词").inputValue(), "从联调记录中提取风险");
    await bind();
    await modal.getByRole("combobox",{name:"第 1 步操作"}).click();
    assert.equal(await modal.getByRole("option",{name:"打开网页"}).count(), 0);
    await page.keyboard.press("Escape");
    await btn("预览操作").click();
    await btn("保存并排队").waitFor();
    await fits("review",modal);
    assert.deepEqual(await calls(), []);
    await page.clock.fastForward(800);
    await btn("保存并排队").evaluate(el => { el.click(); el.click(); });
    await modal.getByText("请核对整理指令",{exact:true}).waitFor();
    const writes = await calls();
    assert.deepEqual(writes.map(row => row[0]), ["automation_save"]);
    const saved = writes[0][1];
    assert.ok(/^[a-f0-9]{32}$/.test(saved.executionId));
    assert.equal(saved.rule.backgroundOnly, true);
    assert.equal(saved.rule.taskId, "local");
    assert.equal(saved.rule.steps[0].confirm, true);

    await page.reload();
    await input.fill("主窗口草稿");
    await page.evaluate(() => {
      window.todoFixture.menuRequested = {type:"automation",command:"/后台 读取记录并整理"};
      window.slashFixture.unsafe = true;
      window.dispatchEvent(new Event("focus"));
    });
    await modal.getByLabel("描述自动化需求").waitFor();
    assert.equal(await modal.getByLabel("描述自动化需求").inputValue(),"读取记录并整理");
    assert.equal(await input.inputValue(),"主窗口草稿");
    await btn("本机解析").click();
    await modal.getByText(/不符合仅后台要求/).waitFor();
    assert.equal(await modal.locator(".review").count(),0);
    await bind();
    await btn("AI 生成").click();
    await btn("确认发送并起草").waitFor();
    assert.deepEqual((await calls()).map(row=>row[0]),["automation_parse","read_ai_settings"]);
    await page.clock.fastForward(800);
    await btn("确认发送并起草").click();
    await modal.getByText(/不符合仅后台要求/).waitFor();
    const blocked = await calls();
    assert.deepEqual(blocked.map(row=>row[0]),["automation_parse","read_ai_settings","automation_propose"]);
    assert.ok(blocked[0][1].backgroundOnly && blocked[2][1].backgroundOnly);
    await page.evaluate(() => window.slashFixture.unsafe = false);
    await page.clock.fastForward(800);
    await btn("确认发送并起草").click();
    await btn("保存并排队").waitFor();
    assert.equal((await calls()).filter(([cmd])=>cmd==="automation_save").length,0);
    await page.evaluate(() => window.slashFixture.lostReply = true);
    await btn("保存并排队").click();
    await modal.getByText(/模拟回执丢失/).waitFor();
    assert.equal((await calls()).filter(([cmd])=>cmd==="automation_save").length,1);
    await btn("保存并排队").click();
    await modal.getByText("请核对整理指令",{exact:true}).waitFor();
    const retry = (await calls()).filter(([cmd])=>cmd==="automation_save");
    assert.equal(retry.length,2);
    assert.equal(retry[0][1].executionId,retry[1][1].executionId);
    await page.reload();
    await input.waitFor();
    await page.evaluate(() => {
      window.todoFixture.actionResults = [{seq:2,name:"整理测试",status:"unknown",stepIndex:0}];
      window.todoFixture.menuRequested = {type:"mode",mode:"compact"};
      window.dispatchEvent(new Event("focus"));
    });
    const warning = page.getByRole("button",{name:"查看需核对的操作"});
    await warning.waitFor();
    assert.equal(await modal.count(),0);
    await warning.click();
    await modal.waitFor();
    assert.deepEqual(await calls(),[]);
    assert.deepEqual(errors,[]);
    console.log("PASS slash menu, paste, queue, strict local/AI draft and quick handoff",platform,width);
  } catch (err) {
    console.error(errors, await modal.allInnerTexts().catch(()=>[]));
    throw err;
  } finally { await page.close(); }
}

try {
  await server.listen();
  browser = await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE});
  await exercise("MacIntel",360,460);
  await exercise("Win32",320,340);
} finally {
  await browser?.close();
  await server.close();
}
