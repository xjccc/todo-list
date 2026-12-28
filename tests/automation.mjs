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
    parses:[], desktopReads:0, targetReads:[], available:true, delayTargets:false,
    permission:{state:"denied",detail:"在「隐私与安全 → 系统与 App 保护覆盖」中为待办清单允许目标应用。未列出时点「＋」查看最近请求。"},
    permissionReads:0, requests:[], starts:[],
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
        state.starts.push(structuredClone(args));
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
      case "desktop_permission":
        state.permissionReads++;
        if (state.failProbe) throw "模拟权限状态读取失败";
        return structuredClone(state.permission);
      case "request_desktop_permission":
        state.requests.push(structuredClone(args ?? {}));
        if (state.failRequest) throw "模拟系统设置启动失败";
        if (state.holdRequest) return new Promise(resolve=>state.releaseRequest=resolve);
        return;
      case "desktop_info":
        state.desktopReads++;
        return state.available ? {available:true,detail:"可访问",apps:["备忘录","日历"]}
          : {available:false,detail:"请开启辅助功能权限",apps:[]};
      case "desktop_targets":
        state.targetReads.push(structuredClone(args));
        if (state.delayTargets) return new Promise(resolve=>state.reply=()=>resolve(["旧窗口"]));
        return args.kind==="appCheck" ? ["日程","新建"] : ["正文"];
      case "automation_parse": {
        state.parses.push(structuredClone(args));
        const step={kind:"openUrl",confirm:true,app:"",target:"",text:"",url:""};
        if (args.prompt.startsWith("https://"))
          return {name:"打开网页",trigger:"manual",offsetMinutes:0,steps:args.prompt.split("\n").map(url=>({...step,url}))};
        if (args.prompt==="截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」")
          return {name:"操作 备忘录",trigger:"due",offsetMinutes:-10,steps:[
            {...step,kind:"appFill",app:"备忘录",target:"正文",text:"{{待办.标题}}"},
            {...step,kind:"appClick",app:"备忘录",target:"保存"},
          ]};
        throw "有步骤没看懂。可按示例修改、手动编排，或选择用 AI 起草。";
      }
      case "automation_propose":
        state.proposals.push(structuredClone(args));
        return {name:"提醒测试",trigger:"due",offsetMinutes:-45,steps:[{...state.rules[0].steps[0],confirm:true}]};
      default: return invoke(cmd,args);
    }
  };
}

async function exercisePermissionRecovery(page, modal, button, fits) {
  const authorize = button("立即授权"), recheck = button("重新检测");
  const card = modal.getByRole("group",{name:"桌面操作权限"});
  const status = text => card.getByText(text,{exact:true}).waitFor();
  const writes = () => page.evaluate(()=>{
    const {starts,decisions,writes} = window.automationFixture;
    return {starts:starts.length,decisions:decisions.length,writes:writes.length};
  });
  // The backend classifies legacy permission receipts without changing their outcome.
  const before = await writes();
  const reads = await page.evaluate(()=>{
    const f = window.automationFixture;
    f.permission = {state:"denied",detail:"在「隐私与安全性 → 辅助功能」中开启「待办清单」。"};
    f.runs = [2,1].map(id=>({
      id,ruleId:f.rules.at(-1).id,taskId:"local",name:"操作 Safari",scheduledAt:"2026-12-27 22:18",
      status:"failed",stepIndex:0,detail:"执行时未获桌面操作权限。",output:"",permissionDenied:true
    }));
    return f.permissionReads;
  });
  await button("更多设置").click();
  await button("执行中心").click();
  await status("未授权");
  assert.equal(await authorize.count(),1);
  assert.equal(await recheck.count(),1);
  assert.equal(await page.evaluate(()=>window.automationFixture.permissionReads),reads+1);
  assert.equal(await page.evaluate(()=>window.automationFixture.requests.length),0);
  assert.ok(await authorize.evaluate(el=>{
    const {left,top,width,height}=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(left+width/2,top+height/2));
  }),"立即授权 must be reachable in the first failed item without scrolling");
  await fits("permission-denied");

  await authorize.click();
  await modal.getByText(/返回后将自动检测/).waitFor();
  await status("未授权");
  await recheck.click();
  await status("未授权");

  // A double click must request only once, even if focus returns before the IPC reply.
  await page.evaluate(()=>window.automationFixture.holdRequest=true);
  await authorize.evaluate(node=>{node.click();node.click();});
  await page.waitForFunction(()=>!!window.automationFixture.releaseRequest);
  assert.equal(await page.evaluate(()=>window.automationFixture.requests.length),2);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.holdRequest=false;
    window.dispatchEvent(new Event("focus"));
    f.permission={state:"granted",detail:"仅对允许的应用生效。可在「系统与 App 保护覆盖」核对目标应用。"};
    f.releaseRequest();
  });
  await status("已授权");
  await button("权限设置").waitFor();
  assert.equal(await authorize.count(),0);
  assert.equal(await modal.getByText("执行失败",{exact:true}).count(),2);
  await card.scrollIntoViewIfNeeded();
  await fits("permission-granted");

  await page.evaluate(()=>window.automationFixture.failProbe=true);
  await recheck.click();
  await status("暂不可用");
  assert.equal(await authorize.count(),0);
  await page.evaluate(()=>{
    window.automationFixture.failProbe=false;
    window.automationFixture.failRequest=true;
    window.automationFixture.permission={state:"unknown",detail:"请检查待办清单权限。"};
  });
  await recheck.click();
  await status("待确认");
  await authorize.click();
  await modal.getByText(/无法打开系统设置/).waitFor();
  await page.evaluate(()=>window.automationFixture.permission={state:"notRequired",detail:""});
  await recheck.click();
  await status("无需授权");
  assert.equal(await authorize.count(),0);
  assert.equal(await button("权限设置").count(),0);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.requests),[{},{},{}]);
  assert.deepEqual(await writes(),before);
  await button("关闭执行中心").click();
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
    await modal.getByLabel("描述自动化需求").waitFor();
    assert.ok(await modal.getByLabel("描述自动化需求").evaluate(el=>document.activeElement===el));
    await fits("composer");
    assert.equal(await button("生成预览").isDisabled(),true);
    await button("手动编排").click();
    await modal.getByLabel("操作名称").waitFor();
    await fits("editor");
    await button("编辑步骤（1）").click();
    await pick("第 1 步操作","个人微信草稿");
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
    const intent=modal.getByLabel("描述自动化需求");
    await intent.fill("提前45分钟准备催办消息");
    await button("生成预览").click();
    await modal.getByText(/有步骤没看懂/).waitFor();
    assert.equal(await page.evaluate(()=>window.automationFixture.proposals.length),0);
    await page.evaluate(()=>{
      window.todoFixture.credential=true;
      Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"example"});
    });
    await modal.getByText("用 AI 起草操作").click();
    assert.equal(await intent.inputValue(),"提前45分钟准备催办消息");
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

    await page.evaluate(()=>window.todoFixture.credential=false);
    await button("添加操作").click();
    const links="https://example.org/one\nhttps://example.org/two";
    await intent.fill(links);
    await button("生成预览").click();
    await modal.getByText("截止时 · 2026-12-29 00:15").waitFor();
    await modal.getByText("https://example.org/two",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),4);
    await button("返回修改").click();
    await button("重新描述").click();
    assert.equal(await intent.inputValue(),links);
    await intent.fill("");
    await button("操作应用").click();
    await fits("desktop-intent");
    assert.equal(await page.evaluate(()=>window.automationFixture.permissionReads),0);
    await button("生成预览").click();
    await modal.getByText("截止前 10 分钟 · 2026-12-29 00:05").waitFor();
    await modal.getByText("备忘录 · 正文").waitFor();
    await modal.getByText("备忘录 · 保存").waitFor();
    assert.equal(await modal.getByText("需确认",{exact:true}).count(),2);
    assert.equal(await modal.locator(".sample").innerText(),"BMS 联调");
    assert.equal(await page.evaluate(()=>window.automationFixture.desktopReads),0);
    await button("立即授权").waitFor();
    await fits("desktop-preview");
    await modal.getByRole("group",{name:"桌面操作权限"}).scrollIntoViewIfNeeded();
    await fits("permission-preview");
    await page.evaluate(()=>window.automationFixture.available=false);
    await button("检查本机应用").click();
    await modal.getByText("请开启辅助功能权限").waitFor();
    await page.evaluate(()=>{
      window.automationFixture.available=true;
      window.automationFixture.permission={state:"granted",detail:""};
      window.dispatchEvent(new Event("focus"));
    });
    await modal.getByText("已授权",{exact:true}).waitFor();
    await modal.getByText("请开启辅助功能权限").waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>window.automationFixture.desktopReads),1);
    await button("检查本机应用").click();
    await modal.getByText(/应用已打开/).waitFor();
    await button("返回修改").click();
    await page.evaluate(()=>window.automationFixture.permission={state:"unavailable",detail:"请解锁电脑。"});
    await button("重新检测").click();
    await modal.getByText("请解锁电脑。").waitFor();
    assert.equal(await button("立即授权").count(),0);
    await page.evaluate(()=>window.automationFixture.permission={state:"granted",detail:""});
    await button("重新检测").click();
    await modal.getByText("已授权",{exact:true}).waitFor();
    await fits("permission-editor");
    await addStep(3,"检查应用控件");
    const third=modal.getByRole("region",{name:"操作 3"});
    await third.getByRole("button",{name:"选应用"}).click();
    await button("日历").click();
    assert.equal(await third.getByLabel("应用名称").inputValue(),"日历");
    await page.evaluate(()=>window.automationFixture.delayTargets=true);
    await third.getByRole("button",{name:"选控件"}).click();
    await page.waitForFunction(()=>!!window.automationFixture.reply);
    await third.getByLabel("应用名称").fill("其他应用");
    await page.evaluate(()=>{
      window.automationFixture.reply();
      window.automationFixture.delayTargets=false;
    });
    await third.getByLabel("应用名称").fill("日历");
    await third.getByRole("button",{name:"选控件"}).click();
    await button("日程").waitFor();
    assert.equal(await button("旧窗口").count(),0);
    await button("重新检测").click();
    await button("日程").waitFor({state:"detached"});
    await third.getByRole("button",{name:"选控件"}).click();
    await button("日程").waitFor();
    await fits("desktop-controls");
    await button("日程").click();
    assert.equal(await third.getByLabel("控件名称").inputValue(),"日程");
    assert.equal(await third.getByRole("checkbox").count(),0);
    await button("预览操作").click();
    await modal.getByText("日历 · 日程").waitFor();
    await button("保存并启用").click();
    await modal.getByText("操作已保存").waitFor();
    const result=await page.evaluate(()=>{ const {proposals,parses,targetReads,writes}=window.automationFixture; return {proposals,parses,targetReads,writes}; });
    assert.equal(result.proposals.length,1);
    assert.equal(result.parses.length,3);
    assert.deepEqual(result.parses[1],{prompt:links});
    assert.deepEqual(result.targetReads.at(-1),{app:"日历",kind:"appCheck"});
    assert.equal(result.writes.length,5);
    assert.equal(result.writes.at(-1).expectedRevision,null);
    assert.deepEqual(result.writes.at(-1).rule.steps.map(step=>[step.kind,step.app,step.target,step.confirm]),[
      ["appFill","备忘录","正文",true],["appClick","备忘录","保存",true],["appCheck","日历","日程",true],
    ]);
    await button("关闭执行中心").click();
    await exercisePermissionRecovery(page,modal,button,fits);
    assert.deepEqual(errors,[]);
    console.log("PASS: local and AI drafts, desktop permissions and controls, templates, credentials, approval and lost reply",width,height);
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
