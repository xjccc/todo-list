import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";

const tasks = [{id:"local",title:"BMS 联调",dueDate:"2026-12-29",dueTime:"00:15",completed:false,createdOrder:1}];
const server = await createServer({ server:{host:"127.0.0.1",port:0,strictPort:false}, logLevel:"error" });
let browser;

function installAutomation() {
  const state = window.automationFixture = {
    rules:[], runs:[], writes:[], decisions:[], proposals:[], searches:[], saves:[],
    profile:{organizationId:"org",hasToken:true,hasWecom:true,hasWebhook:false,revision:"rev-1"}
  };
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  api.invoke = async (cmd, args) => {
    switch (cmd) {
      case "automation_list": return structuredClone({rules:state.rules,runs:state.runs});
      case "automation_pending": return state.runs.filter(run => run.status==="pending").length;
      case "integration_profile": return structuredClone(state.profile);
      case "integration_save":
        state.saves.push(structuredClone(args));
        return;
      case "integration_search":
        state.searches.push(structuredClone(args));
        return [{id:"item_1",number:"BMS-218",title:"联调测试",status:"进行中"}];
      case "automation_save": {
        if (args.expectedRevision && args.expectedRevision!==state.profile.revision) throw "连接已更改";
        const task = window.todoFixture.tasks.find(t=>t.id===args.rule.taskId);
        if (args.rule.enabled && args.expectedTask?.title!==task.title) throw "待办已更改";
        state.writes.push(structuredClone(args));
        state.rules=state.rules.filter(r=>r.id!==args.rule.id).concat(structuredClone(args.rule));
        return;
      }
      case "automation_delete":
        state.rules=state.rules.filter(r=>r.id!==args.expected.id);
        return;
      case "automation_start": {
        const rule = state.rules.find(r=>r.id===args.ruleId);
        state.runs.push({
          id:1,ruleId:rule.id,taskId:rule.taskId,name:rule.name,scheduledAt:"2026-12-28 23:45",
          status:"pending",stepIndex:0,detail:"生成个人微信草稿，需自行发送 · BMS 联调",output:""
        });
        return;
      }
      case "automation_decide": {
        state.decisions.push(structuredClone(args));
        const run = state.runs.find(r=>r.id===args.id);
        run.status=args.approve ? "succeeded" : "skipped";
        run.output=args.approve ? "BMS 联调草稿" : "";
        throw "模拟回执丢失";
      }
      case "automation_propose":
        state.proposals.push(structuredClone(args));
        return {name:"提醒测试",trigger:"due",offsetMinutes:-45,steps:[{...state.rules[0].steps[0],confirm:true}]};
      default: return invoke(cmd,args);
    }
  };
}

async function exercise(width, height, material, colorScheme) {
  const page = await browser.newPage({viewport:{width,height},colorScheme,timezoneId:"Asia/Shanghai"});
  const errors = [];
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(45000);
  page.on("pageerror",error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-27T06:40:00Z"));
  // Install in a single script so the automation mock wraps the base IPC
  // deterministically even if the browser reorders independent init scripts.
  await page.addInitScript({content:`
    (${installDesktopFixture.toString()})(${JSON.stringify({tasks,material})});
    (${installAutomation.toString()})();
  `});
  const button = name => page.getByRole("button",{name,exact:true});
  const modal = page.locator("dialog.actions-center");
  const pick = async (label, name) => {
    await modal.getByRole("combobox",{name:label,exact:true}).click();
    await modal.getByRole("option",{name,exact:true}).click();
  };
  const addStep = async (index, name) => {
    await button("添加下一步").click();
    await pick("第 " + index + " 步操作",name);
  };
  const renameFromOtherWindow = async title => {
    await page.evaluate(title=>{
      window.todoFixture.tasks[0].title=title;
      window.todoFixture.quickRevision++;
    },title);
    await page.locator(".task-list").getByText(title,{exact:true}).first().waitFor();
  };
  const fits = async name => {
    assert.ok(await modal.evaluate(el=>[el,...el.querySelectorAll(".panel-scroll")].every(node =>
      node.scrollWidth<=node.clientWidth && node.getBoundingClientRect().bottom<=innerHeight)));
    if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/"+name+"-"+width+".png"});
  };
  try {
    await page.goto(server.resolvedUrls.local[0]);
    await button("任务操作：BMS 联调").click();
    await button("自定义操作…").click();
    await modal.getByLabel("操作名称").waitFor();
    await fits("editor");
    await button("编辑步骤（1）").click();
    await modal.getByLabel("微信草稿",{exact:true}).waitFor();
    await fits("steps");
    await button("提前").click();
    await modal.getByText("截止前 30 分钟 · 2026-12-28 23:45").waitFor();
    await modal.getByText("关联云效（可选）").click();
    await modal.getByText("在云效项目中搜索").click();
    await modal.getByLabel("云效项目 ID").fill("project_1");
    await modal.getByLabel("搜索工作项").fill("联调");
    await button("搜索").click();
    await modal.getByRole("button",{name:/BMS-218/}).click();
    assert.equal(await modal.getByLabel("工作项 ID").inputValue(),"item_1");
    await modal.getByLabel("只在以下状态执行").fill("进行中");
    await addStep(2,"云效发布流水线");
    await modal.getByLabel("流水线 ID").fill("0");
    assert.equal(await modal.getByLabel("流水线 ID").evaluate(el=>el.checkValidity()),false);
    await modal.getByLabel("流水线 ID").fill("42");
    await modal.getByLabel("代码库地址").fill("https://example.org/bms");
    await modal.getByLabel("发布标签").fill("v1.8.0");
    await fits("pipeline");
    await button("预览操作").click();
    await modal.getByText(/流水线 42/).waitFor();
    assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),0);
    await fits("preview");
    await page.evaluate(()=>window.automationFixture.profile.revision="rev-2");
    await button("保存并启用").click();
    await modal.getByText("连接已更改").waitFor();
    await button("返回修改").click();
    await button("预览操作").click();
    await renameFromOtherWindow("BMS 更新");
    await button("保存并启用").click();
    await modal.getByText("待办已更改").waitFor();
    await renameFromOtherWindow("BMS 联调");
    await button("返回修改").click();
    await button("预览操作").click();
    await button("保存并启用").click();
    await button("手动执行").waitFor();
    await modal.getByText(/替代本次定时操作/).waitFor();
    const [{rule,expected,expectedRevision,expectedTask}] = await page.evaluate(()=>window.automationFixture.writes);
    assert.equal(expected,null);
    assert.deepEqual(expectedTask,{...tasks[0],priority:"normal"});
    assert.equal(expectedRevision,"rev-2");
    assert.equal(rule.workitemId,"item_1");
    assert.equal(rule.offsetMinutes,-30);
    assert.equal(rule.steps[1].kind,"pipeline");
    assert.equal(rule.steps[1].confirm,true);
    assert.equal(rule.steps[1].text,"");
    await button("存为模板").click();
    await button("预览操作").click();
    await button("保存模板").click();
    await button("套用").click();
    await button("预览操作").click();
    await button("保存并启用").click();
    await modal.getByRole("button",{name:"手动执行"}).nth(1).waitFor();
    const writes = await page.evaluate(()=>window.automationFixture.writes);
    assert.equal(writes.length,3);
    assert.equal(new Set(writes.map(x=>x.rule.id)).size,3);
    assert.equal(writes[1].rule.enabled,false);
    assert.equal(writes[1].expectedTask,null);
    assert.equal(writes[1].rule.taskId,"");
    assert.equal(writes[2].rule.taskId,"local");
    await button("手动执行").first().click();
    await modal.getByText(/生成个人微信草稿/).waitFor();
    await fits("pending");
    await button("关闭执行中心").click();
    await page.getByText("1 项操作待确认").waitFor();
    await button("查看待确认操作").click();
    await button("确认执行").click();
    await modal.getByText("模拟回执丢失").waitFor();
    await modal.getByText("BMS 联调草稿").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[{id:1,approve:true}]);
    await button("关闭执行中心").click();
    await button("查看待确认操作").waitFor({state:"detached"});
    await button("更多设置").click();
    await button("执行中心").click();
    await button("连接").click();
    await modal.getByLabel("通用 Webhook 地址",{exact:true}).fill("https://example.org/hook");
    await button("保存连接").click();
    await modal.getByText("连接已保存").waitFor();
    assert.equal(await modal.getByLabel("通用 Webhook 地址",{exact:true}).inputValue(),"");
    assert.deepEqual(await page.evaluate(()=>window.automationFixture.saves),[{
      token:null,wecom:null,webhook:"https://example.org/hook",organizationId:"org",expectedRevision:"rev-2"
    }]);
    await fits("connections");
    await button("操作").click();
    await button("编辑").first().click();
    await addStep(3,"按云效状态完成待办");
    await button("上移第 3 步").click();
    assert.equal(await button("预览操作").isDisabled(),true);
    await button("下移第 2 步").click();
    await modal.getByLabel("只在以下状态执行").fill("");
    assert.equal(await button("预览操作").isDisabled(),true);
    await modal.getByLabel("只在以下状态执行").fill("已完成");
    await pick("触发方式","完成时");
    assert.equal(await button("预览操作").isDisabled(),true);
    await pick("触发方式","手动执行");
    await button("预览操作").click();
    await modal.getByText(/触发时若云效状态为/).waitFor();
    await button("保存并启用").click();
    await modal.getByText("操作已保存").waitFor();
    const finished = await page.evaluate(()=>window.automationFixture.writes.at(-1));
    assert.deepEqual(finished.expected,rule);
    assert.equal(finished.rule.steps[2].kind,"finish");
    assert.equal(finished.rule.steps[2].confirm,true);
    assert.equal(finished.rule.steps[2].text,"");
    assert.equal(finished.rule.offsetMinutes,0);
    await button("添加操作").click();
    await page.evaluate(()=>{
      window.todoFixture.credential=true;
      Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"example"});
    });
    await modal.getByText("用 AI 起草操作").click();
    await modal.getByLabel("描述自动化需求").fill("提前45分钟准备催办消息");
    await button("确认发送并起草").click();
    await modal.getByText(/已填入建议/).waitFor();
    assert.equal(await modal.getByLabel("操作名称").inputValue(),"提醒测试");
    assert.equal(await modal.getByLabel("相差分钟").inputValue(),"45");
    assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),4);
    assert.deepEqual(await page.evaluate(()=>Object.keys(window.automationFixture.proposals[0]).sort()),["approved","config","prompt","requestId"]);
    await pick("第 1 步操作","打开网页");
    await modal.getByLabel("网页地址").fill("https://example.org");
    await addStep(2,"Chrome 预填表单");
    await modal.getByLabel("网页地址").last().fill("https://example.org");
    await modal.getByLabel("表单字段").fill("weeklyReport");
    await addStep(3,"AI 生成内容");
    await addStep(4,"通知企微群");
    await modal.getByText("插入变量").last().click();
    await button("上一步.结果").click();
    assert.match(await modal.getByLabel("通知内容").inputValue(),/上一步.结果/);
    await addStep(5,"云效创建并指派");
    await modal.getByLabel("项目 ID",{exact:true}).fill("project-1");
    await modal.getByLabel("工作项类型 ID").fill("type_1");
    await modal.getByLabel("负责人用户 ID").fill("user_1");
    await addStep(6,"调用 Webhook");
    await modal.getByText("插入变量").last().click();
    await button("云效.编号").click();
    assert.match(await modal.getByLabel("消息正文").inputValue(),/云效.编号/);
    await button("预览操作").click();
    await modal.getByText(/请配置Webhook/).waitFor();
    assert.equal(await button("保存并启用").isDisabled(),true);
    await button("返回修改").click();
    await button("移除第 6 步").click();
    await button("预览操作").click();
    await modal.getByText(/会向外部服务发送数据/).waitFor();
    assert.equal(await button("保存并启用").isEnabled(),true);
    await fits("outgoing");
    await page.keyboard.press("Escape");
    await button("放弃修改").click();
    await button("关闭执行中心").click();
    assert.deepEqual(errors,[]);
    console.log("PASS: automation rules, credentials, AI draft, templates, approval and lost reply",width,height);
  } catch (error) {
    console.error(errors,await modal.allInnerTexts());
    throw error;
  } finally { await page.close(); }
}
try {
  await server.listen();
  browser = await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE ? {executablePath:process.env.BROWSER_EXECUTABLE} : {})});
  await exercise(360,460,"liquidGlass","light");
  await exercise(320,340,"mica","dark");
} finally {
  await browser?.close();
  await server.close();
}
