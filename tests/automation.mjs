import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";
import { exerciseAutomationHistory } from "./automation-history.mjs";
import { exerciseActionResults } from "./action-results.mjs";
import { exerciseAutomationImages } from "./automation-images.mjs";
import { exercisePastedGrid } from "./pasted-grid.mjs";
import { checkPortableTemplates, exerciseTemplateTransfer } from "./template-transfer.mjs";
import { exerciseWeeklyPreview } from "./weekly-preview.mjs";
import { exerciseParkedDraft } from "./automation-drafts.mjs";
import { exerciseNaturalTemplate } from "./template-composer.mjs";

const tasks = [{id:"local",title:"BMS 联调",dueDate:"2026-12-29",dueTime:"00:15",completed:false,createdOrder:1}];
const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
assert.equal(config.app.windows.find(win => win.label === "main").acceptFirstMouse, true);
// A Vue hot reload remounts the dialog and discards the preview under test.
// This suite runs alongside the main and quick-entry windows. Keep Vite's
// dependency prebundling independent from their dev servers.
const server = await createServer({ cacheDir: "node_modules/.vite-automation", server:{host:"127.0.0.1",port:0,strictPort:false,hmr:false}, logLevel:"error" });
let browser;

function installAutomation() {
  const state = window.automationFixture = {
    logins:[], resumptions:[], imageChecks:[],
    plugins:{desktop:true,session:false,feishu:false}, pluginWrites:[],
    worklog:{enabled:false,revision:0}, worklogWrites:[],
    rules:[], runs:[], writes:[], decisions:[], rechecks:[], proposals:[], searches:[], saves:[],
    parses:[], aiSettingsReads:0, desktopReads:0, targetReads:[], preflights:[], delayTargets:false, materialReads:[],
    permission:{state:"denied",detail:"在「隐私与安全 → 系统与 App 保护覆盖」中为待办清单允许目标应用。未列出时点「＋」查看最近请求。"},
    permissionReads:0, requests:[], starts:[],
    profile:{organizationId:"org",hasToken:true,hasWecom:true,hasWebhook:false,revision:"rev-1"}
  };
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  api.invoke = async (cmd, args) => {
    switch (cmd) {
      case "read_smart_prefs": {
        if (state.prefsError) throw Error("本机设置读取失败");
        const config=window.todoFixture.aiConfig;
        return {ready:config.enabled && !!config.model,profileRevision:config.revision};
      }
      case "read_ai_settings":
        state.aiSettingsReads++;
        return invoke(cmd,args);
      case "automation_plugins": return structuredClone(state.plugins);
      case "automation_set_plugins":
        state.pluginWrites.push(structuredClone(args));
        if (Object.keys(state.plugins).some(key=>args.expected[key]!==state.plugins[key])) throw "插件设置已变化";
        state.plugins=structuredClone(args.plugins);
        return structuredClone(state.plugins);
      case "automation_list": {
        state.listReads=(state.listReads ?? 0)+1;
        if (state.holdList) {
          state.holdList=false;
          await new Promise(resolve=>state.releaseList=resolve);
        }
        // Pending first, newest first, as in storage/automation.rs. Approving
        // one item can move another item's button to the same screen position.
        const runs = [...state.runs].sort((a,b)=>
          Number(b.status==="pending")-Number(a.status==="pending") || b.id-a.id);
        return structuredClone({rules:state.rules,runs,links:state.links});
      }
      case "automation_unlink_bug": {
        const link=state.links.find(link=>link.taskId===args.taskId&&link.url===args.url);
        if (!link) throw "联动已变化";
        (state.unlinks??=[]).push(structuredClone(args));
        state.links=state.links.filter(item=>item!==link);
        return;
      }
      case "automation_pending": return state.runs.filter(run => run.status==="pending").length;
      case "session_candidates": {
        state.materialReads.push(structuredClone(args));
        const week=args.date==="2026-12-27"
          ? {start:"2026-12-21",end:"2026-12-27",next:"2027-01-03"}
          : {start:"2026-12-28",end:"2027-01-03",next:"2027-01-10"};
        const rows=[{id:"patch",title:"BMS 修复"},{id:"test",title:"BMS 联测"},{id:"other",title:"预约"}];
        const eligible=rows.filter(row=>row.title.includes(args.keyword));
        const excluded=args.keyword ? 0 : 1;
        if (args.keyword==="慢请求") await new Promise(resolve=>state.replyMaterials=resolve);
        if (args.keyword==="无效回执") return {...week,matched:1,eligible:[{id:args.taskId,title:"当前任务"}],excluded:0,inRange:4};
        return {...week,inRange:4,matched:eligible.length+excluded,eligible,excluded};
      }
      case "read_paste_worklog": return structuredClone(state.worklog);
      case "set_paste_worklog": {
        state.worklogWrites.push(structuredClone(args));
        if (state.holdWorklog) {
          state.holdWorklog=false;
          await new Promise(resolve=>state.releaseWorklog=resolve);
        }
        if (args.expectedRevision!==state.worklog.revision) throw "工时设置已变化";
        state.worklog={enabled:args.enabled,revision:args.expectedRevision+1};
        return structuredClone(state.worklogReceipt ?? state.worklog);
      }
      case "integration_profile": state.profileReads=(state.profileReads??0)+1; return structuredClone(state.profile);
      case "integration_save":
        state.saves.push(structuredClone(args));
        return;
      case "integration_search":
        state.searches.push(structuredClone(args));
        return [{id:"item_1",number:"BMS-218",title:"联调测试",status:"进行中"}];
      case "automation_save": {
        if (state.holdSave) {
          state.holdSave=false;
          await new Promise(resolve=>state.releaseSave=resolve);
        }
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
        if (JSON.stringify(rule)!==JSON.stringify(args.expected)) throw "操作已更改，请重新核对";
        state.starts.push(structuredClone(args));
        if (args.executionId) return;
        state.runs.push({
          id:state.runs.length+1,ruleId:rule.id,taskId:rule.taskId,name:rule.name,scheduledAt:"2026-12-28 23:45",
          status:"pending",stepIndex:0,output:"",
          detail:rule.steps[0].kind === "feishuSetCell" ? "「编号」列完整匹配「A-102」 · 替换 · 第 3 行\n「状态」：待处理 → 已完成"
            : rule.steps[0].kind === "yunxiaoEdit" ? "" : rule.steps[0].app || "生成个人微信草稿，需自行发送 · BMS 联调"
        });
        return;
      }
      case "automation_recheck": {
        state.rechecks.push(structuredClone(args));
        const error=state.checkError;
        if (state.holdCheck) {
          state.holdCheck=false;
          await new Promise(resolve=>state.releaseCheck=resolve);
        }
        if (error) throw error;
        if (state.malformedCheck) return "true";
        const run=state.runs.find(r=>r.id===args.id);
        return run?.foregroundAvailable===true && state.canFocus!==false;
      }
      case "automation_login": {
        state.logins.push(structuredClone(args));
        if (state.holdLogin) await new Promise(resolve => state.releaseLogin=resolve);
        const run = state.runs.find(r => r.id === args.id);
        if (!run?.loginRequired || !run.canResume || run.detail !== args.expectedDetail) throw "登录提示已失效";
        return;
      }
      case "automation_resume": {
        state.resumptions.push(structuredClone(args));
        if (state.holdResume) await new Promise(resolve => state.releaseResume=resolve);
        const run=state.runs.find(r=>r.id===args.id);
        if (!run || args.expectedDetail !== run.detail ||
          (args.reconcile ? run.canReconcile !== true : run.canResume !== true)) throw "原记录已变化，请刷新";
        run.canResume = run.canReconcile = false;
        state.runs.push({...run,id:Math.max(...state.runs.map(item=>item.id))+1,status:"queued",reason:undefined,detail:""});
        if (state.loseResume) throw "模拟续做回执丢失";
        return;
      }
      case "automation_decide": {
        state.decisions.push(structuredClone(args));
        const run = state.runs.find(r=>r.id===args.id);
        if (state.rejectDecision || run.status!=="pending" || args.expectedDetail!==run.detail) {
          state.rejectDecision=false;
          throw "待确认内容已变化";
        }
        if (args.approve && state.acceptDecision) {
          run.status="approved";
          return;
        }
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
        return {available:true,detail:"可访问",apps:["备忘录","日历"],choices:[
          {name:"备忘录",identifier:"org.test.notes"},{name:"日历",identifier:"日历"}
        ]};
      case "desktop_preflight": {
        state.preflights.push(structuredClone(args));
        if (state.report) return state.report;
        const report=args.steps.map(({app,target})=>{
          if (state.permission.state==="denied")
            return {ready:false,app:"",detail:"待办清单缺少桌面操作权限，请检查目标应用的授权",choices:[]};
          if (state.problem?.target===target)
            return {ready:false,app:"",detail:state.problem.detail,choices:state.problem.choices ?? [],
              ...(state.problem.targets ? {targets:state.problem.targets} : {})};
          return {ready:true,app:app==="备忘录" ? "笔记工具" : app,detail:"已定位窗口和控件",choices:[]};
        });
        if (!state.holdPreflight) return report;
        return new Promise(resolve=>state.resume=()=>{
          state.holdPreflight=false;
          state.resume=undefined;
          resolve(report);
        });
      }
      case "desktop_targets":
        state.targetReads.push(structuredClone(args));
        if (state.delayTargets) return new Promise(resolve=>state.reply=()=>resolve(["旧窗口"]));
        if (args.kind==="appCheckOff") return ["#archived"];
        return args.kind==="appCheck" ? ["日程","新建","#entry"] : ["正文"];
      case "automation_parse": {
        state.parses.push(structuredClone(args));
        const step={kind:"openUrl",confirm:true,app:"",target:"",text:"",url:""};
        if (args.prompt==="跟进时打开 https://example.org/later")
          return {name:"打开网页",trigger:"followUp",offsetMinutes:0,steps:[{...step,url:"https://example.org/later"}]};
        if (args.prompt.startsWith("https://"))
          return {name:"打开网页",trigger:"manual",offsetMinutes:0,steps:args.prompt.split("\n").map(url=>({...step,url}))};
        if (args.prompt==="截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」")
          return {name:"操作 备忘录",trigger:"due",offsetMinutes:-10,steps:[
            {...step,kind:"appFill",app:"备忘录",target:"正文",text:"{{待办.标题}}"},
            {...step,kind:"appClick",app:"备忘录",target:"保存"},
          ]};
        if (args.prompt==="在「项目管理」中展开「筛选」，勾选「仅显示我的任务」，收起「筛选」")
          return {name:"操作 项目管理",trigger:"manual",offsetMinutes:0,steps:[
            {...step,kind:"appExpand",app:"项目管理",target:"筛选"},
            {...step,kind:"appCheckOn",app:"项目管理",target:"仅显示我的任务"},
            {...step,kind:"appCollapse",app:"项目管理",target:"筛选"},
          ]};
        if (args.prompt==="在「笔记」中等待「正文」，读取「正文」，在「表单」的「姓名」填入上一步结果")
          return {name:"跨应用填写",trigger:"manual",offsetMinutes:0,steps:[
            {...step,kind:"appWait",app:"笔记",target:"正文"},
            {...step,kind:"appRead",app:"笔记",target:"正文"},
            {...step,kind:"appFill",app:"表单",target:"姓名",text:"{{上一步.结果}}"},
          ]};
        throw "有步骤没看懂。可按示例修改、手动编排，或选择用 AI 起草。";
      }
      case "automation_image_support": {
        state.imageChecks.push(structuredClone(args));
        const supported = state.imageSupported === true;
        if (state.holdImageCheck) await new Promise(resolve => state.releaseImageCheck = resolve);
        return supported;
      }
      case "automation_propose":
        state.proposals.push(structuredClone(args));
        if (state.imageError && args.image) throw state.imageError;
        if (state.holdProposal) await new Promise(resolve => state.releaseProposal = resolve);
        if (state.proposal) return structuredClone(state.proposal);
        return {name:"提醒测试",trigger:"due",offsetMinutes:-45,steps:[{...state.rules[0].steps[0],confirm:true}]};
      default: return invoke(cmd,args);
    }
  };
}

async function assertReachable(button) {
  assert.ok(await button.evaluate(el=>{
    const {left,top,width,height}=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(left+width/2,top+height/2));
  }),await button.innerText()+" should be reachable without scrolling");
}

// Two separate activations at the same point (both detail=1), as can happen
// when the next screen replaces the button underneath a desktop controller.
async function clickTwiceAtSamePoint(page, control, next) {
  await control.click({trial:true});
  const {x,y,width,height}=await control.boundingBox();
  await page.mouse.click(x+width/2,y+height/2);
  await next.waitFor();
  await page.mouse.click(x+width/2,y+height/2);
}

async function assertBlockedAfterGuard(page, save) {
  // The 600 ms click guard alone must not make an invalid plan look blocked.
  await page.waitForTimeout(700);
  assert.equal(await save.isDisabled(),true);
}

// These scenarios intentionally exercise actions or batch approvals
// outside the background-only allowlist. Every new draft must opt out.
async function allowForeground(modal) {
  const background = modal.getByRole("checkbox", { name: "仅后台操作", exact: true });
  assert.ok(await background.isChecked());
  await background.uncheck();
}

async function exerciseDirectDraft(page, modal, button, fits) {
  const wiki = "https://team.feishu.cn/wiki/demo";
  const item = "https://devops.aliyun.com/projex/project/p/task/t1";
  const input = modal.getByLabel("描述自动化需求");
  await page.evaluate(() => {
    window.todoFixture.credential = true;
    Object.assign(window.todoFixture.aiConfig, { enabled:true, model:"mock" });
    const f = window.automationFixture;
    f.plugins.session = f.plugins.feishu = true;
    const step = { confirm:true, app:"", target:"", field:"", text:"", url:"" };
    f.proposal = { name:"周报", trigger:"manual", offsetMinutes:0, steps:[
      { ...step, kind:"session", app:"provider", source:"week", text:"按实际进展整理本周工作和下周安排" },
      { ...step, kind:"feishuTable", via:"chrome", field:"项目|阶段\n本周工作|下周计划" },
    ] };
  });
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await fits("draft-start");
  await assertReachable(button("AI 生成"));
  await assertReachable(modal.getByText("更多示例与模板"));
  const viewport = page.viewportSize();
  await page.setViewportSize(viewport.width === 320 ? { width:420, height:530 } : { width:320, height:340 });
  await fits("draft-resized");
  await assertReachable(button("AI 生成"));
  await page.setViewportSize(viewport);
  await button("查找并修改").press("Enter");
  await page.keyboard.insertText(wiki);
  assert.equal(await input.inputValue(), wiki + " 查找「A-102」，把「状态」改为「已完成」");
  await input.fill("");
  await button("新增记录").click();
  await page.keyboard.insertText(wiki);
  assert.equal(await input.inputValue(), wiki + " 新增一行「编号=A-103，状态=待处理」");
  await input.fill("");
  await button("追加正文").click();
  await page.keyboard.insertText(wiki);
  assert.equal(await input.inputValue(), wiki + " 在「会议记录」下追加正文「已确认」");
  await input.fill("");
  await modal.getByText("更多示例与模板").click();
  await button("云效改状态").press("Enter");
  await page.keyboard.insertText(item);
  assert.equal(await input.inputValue(), "把 " + item + " 的状态改为「处理中」");
  await input.fill(item);
  await button("添加评论").click();
  await page.keyboard.insertText("联调通过");
  assert.equal(await input.inputValue(), item + "，添加评论「联调通过」");
  await input.fill(item);
  await button("修改状态").click();
  await page.keyboard.insertText("已完成");
  assert.equal(await input.inputValue(), item + "，状态改为「已完成」");
  await input.fill(wiki + "?from=share");
  assert.equal(await button("修改单元格").count(), 0);
  await input.fill(wiki);
  await button("修改单元格").waitFor();
  assert.equal(await button("用本周待办填周报").count(), 0);
  await fits("draft-feishu-link");
  await assertReachable(button("追加正文"));
  const prompt = "整理本周待办，填写飞书周报";
  await input.fill(prompt);
  assert.equal(await page.evaluate(() => window.automationFixture.aiSettingsReads), 0);
  await button("AI 生成").press("Enter");
  const confirm = button("确认发送并起草");
  await confirm.waitFor();
  await modal.getByText(/可能产生费用/).waitFor();
  await fits("draft-confirm");
  await assertReachable(confirm);
  assert.deepEqual(await page.evaluate(() => window.automationFixture.proposals), []);
  await page.evaluate(() => window.automationFixture.holdProposal = true);
  await confirm.click();
  await page.waitForFunction(() => !!window.automationFixture.releaseProposal);
  await page.evaluate(() => {
    const f = window.automationFixture;
    f.holdProposal = false;
    window.dispatchEvent(new Event("smart-prefs-changed"));
    f.releaseProposal();
  });
  await modal.getByRole("alert").filter({hasText:"AI 设置已变化"}).waitFor();
  assert.equal((await input.inputValue()).trim(), prompt);
  await button("AI 生成").click();
  await confirm.click();
  const save = button("保存并启用");
  const url = modal.getByLabel("飞书链接");
  await url.fill(wiki + "?from=share");
  await assertBlockedAfterGuard(page, save);
  await url.fill(wiki);
  await modal.getByLabel("文档内标题或工作表名").fill("测试成员");
  await modal.getByText("飞书 · 链接指向的页面 · 测试成员").waitFor();
  await fits("draft-report");
  const data = await page.evaluate(() => window.automationFixture);
  assert.deepEqual(data.proposals.map(p => p.prompt), [prompt, prompt]);
  assert.deepEqual(data.proposals.map(p => p.backgroundOnly), [true, true]);
  assert.deepEqual([data.writes,data.starts,data.decisions,data.parses], [[],[],[],[]]);
  await save.click();
  await modal.getByText("操作已保存").waitFor();
  const saved = await page.evaluate(() => window.automationFixture.writes[0].rule);
  assert.equal(saved.backgroundOnly, true);
  assert.deepEqual([saved.steps[1].url,saved.steps[1].app], [wiki,"测试成员"]);
  assert.deepEqual(await page.evaluate(() => window.automationFixture.starts), []);
}

async function exerciseFeishuEdit(page, modal, button, pick, fits) {
  const wiki = "https://team.feishu.cn/wiki/roadmap";
  const sheets = "https://team.feishu.cn/sheets/roadmap";
  const input = modal.getByLabel("描述自动化需求");
  const state = () => page.evaluate(() => window.automationFixture);
  const open = async () => {
    await page.evaluate(() => window.automationFixture.plugins.feishu = true);
    await button("任务操作：BMS 联调").click();
    await button("自定义操作…").click();
  };
  await open();
  await input.fill(sheets);
  assert.equal(await button("追加正文").count(), 0);
  await button("新增记录").click();
  assert.equal(await modal.getByLabel("飞书链接").inputValue(), sheets);
  assert.equal(await modal.getByRole("combobox", {name:"写入方式"}).getAttribute("value"), "cli");
  assert.equal(await modal.getByRole("combobox", {name:"触发方式"}).getAttribute("value"), "manual");
  assert.equal(await button("添加下一步").count(), 0);
  assert.equal(await modal.getByText("插入变量").count(), 0);
  await modal.getByLabel("列名").fill("姓名|状态");
  await modal.getByLabel("新增内容").fill("张三");
  await button("预览操作").click();
  await modal.getByRole("alert").filter({hasText:"一一对应"}).waitFor();
  await assertBlockedAfterGuard(page, button("保存并启用"));
  await modal.getByLabel("新增内容").fill("张三|已完成");
  await modal.getByRole("alert").waitFor({state:"hidden"});
  await button("返回修改").click();
  await button("预览操作").click();
  await modal.getByText("姓名 → 张三").waitFor();
  await modal.getByText("状态 → 已完成").waitFor();
  await fits("draft-feishu-add");
  await button("返回修改").click();
  await pick("第 1 步操作", "修改飞书单元格");
  assert.equal(await modal.getByLabel("飞书链接").inputValue(), sheets);
  await modal.getByLabel("查找内容（完整匹配）").fill("订单导出");
  await modal.getByLabel("要修改的列名").fill("备注");
  await fits("draft-exact-search");
  await modal.getByLabel("改为").fill("已联系");
  await pick("第 1 步操作", "追加飞书单元格内容");
  assert.equal(await modal.getByLabel("在末尾追加").inputValue(), "已联系");
  await button("预览操作").click();
  await modal.getByText("「备注」末尾追加「已联系」").waitFor();
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const saved = await state();
  assert.deepEqual([saved.materialReads,saved.proposals,saved.starts,saved.decisions,saved.parses], [[],[],[],[],[]]);
  assert.equal(await button("存为模板").count(),0);
  await button("手动执行").waitFor();
  assert.equal(await button("后台预览").count(),0);
  assert.equal(saved.writes.length, 1);
  const [step] = saved.writes[0].rule.steps;
  assert.deepEqual([step.kind,step.target,step.field,step.text,step.url,step.confirm], ["feishuAppendCell","订单导出","备注","已联系",sheets,true]);
  await page.reload();
  await page.evaluate(url => {
    window.todoFixture.credential=true;
    Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"mock"});
    const f = window.automationFixture;
    f.proposal={name:"修改项目状态",trigger:"manual",offsetMinutes:0,steps:[
      {kind:"feishuSetCell", app:"项目组", target:"A-102", field:"状态", text:"已完成", via:"chrome", url, confirm:true},
    ]};
  }, wiki);
  await open();
  const prompt = wiki + " 在「项目组」下查找「A-102」，把「状态」改为「已完成」";
  await input.fill(prompt);
  await button("AI 生成").click();
  await button("确认发送并起草").click();
  await modal.getByText("Google Chrome（Mac） · 项目组").waitFor();
  await modal.getByText("查找内容「A-102」 · 完整匹配").waitFor();
  await modal.getByText("「状态」改为「已完成」").waitFor();
  assert.equal(await modal.getByText(/周报/).count(), 0);
  await fits("draft-feishu-change");
  const ai = await state();
  assert.deepEqual(ai.proposals.map(item => item.prompt), [prompt]);
  assert.deepEqual([ai.writes,ai.starts,ai.decisions,ai.materialReads], [[],[],[],[]]);
  await button("保存并启用").click();
  await button("后台预览").click();
  await modal.getByText(/「编号」列完整匹配「A-102」.*第 3 行/).waitFor();
  await modal.getByText(/待处理 → 已完成/).waitFor();
  const confirmation = button("确认写入飞书");
  await confirmation.waitFor();
  const pending = await state();
  assert.equal(pending.starts.length, 1);
  assert.deepEqual(pending.decisions, []);
  await fits("draft-feishu-confirm");
  await page.evaluate(() => window.automationFixture.acceptDecision = true);
  await confirmation.click();
  await page.waitForFunction(() => window.automationFixture.decisions.length === 1);
  assert.deepEqual((await state()).decisions, [{id:1,approve:true,expectedDetail:pending.runs[0].detail}]);
}

async function exerciseAiSetup(page, modal, button) {
  await page.evaluate(()=>{
    Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"test-model",revision:20});
    window.todoFixture.credential=false;
  });
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  const input = modal.getByLabel("描述自动化需求");
  await input.fill("测试草稿");
  const toggle = button("AI 生成");
  await toggle.click();
  const missing=modal.getByText(/保存当前服务商的密钥/);
  await missing.waitFor();
  assert.equal(await button("确认发送并起草").count(),0);
  await page.evaluate(()=>{
    window.todoFixture.credential=true;
    window.todoFixture.aiConfig.revision++;
    window.dispatchEvent(new Event("smart-prefs-changed"));
  });
  await missing.waitFor({state:"hidden"});
  assert.equal(await input.inputValue(),"测试草稿");
  assert.equal(await page.evaluate(()=>window.automationFixture.aiSettingsReads),1);
  await toggle.click();
  await button("确认发送并起草").waitFor();
  await modal.getByText(/可能产生费用/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.proposals),[]);
}

async function bindTask(modal) {
  const picker = modal.getByRole("combobox", {name:"绑定待办"});
  assert.equal(await picker.getAttribute("value"), "");
  await picker.click();
  await modal.getByRole("option", {name:"BMS 联调", exact:true}).click();
  assert.equal(await picker.getAttribute("value"), "local");
}

async function exerciseYunxiaoEdit(page, modal, button, addStep, fits) {
  await page.evaluate(() => {
    window.automationFixture.plugins.desktop = false;
    window.todoFixture.credential = true;
    Object.assign(window.todoFixture.aiConfig, { enabled:true, model:"mock" });
  });
  const url = "https://devops.aliyun.com/projex/project/example/task/T-9";
  const prompt = url + "，状态改为「进行中」，添加评论「开始联调」";
  const data = () => page.evaluate(() => window.automationFixture);
  await button("更多设置").click();
  await button("AI 助手").click();
  const input = page.getByLabel("待办内容和要求");
  await input.fill(prompt);
  await button("预览发送内容").waitFor();
  await button("起草网页操作").press("Enter");
  const description = modal.getByLabel("描述自动化需求");
  assert.equal(await description.inputValue(), prompt);
  assert.equal(await page.evaluate(() => window.todoFixture.aiCalls.length), 0);
  const initial = await data();
  assert.deepEqual([initial.parses, initial.proposals, initial.writes, initial.starts], [[], [], [], []]);
  await allowForeground(modal);
  await description.fill("");
  await modal.getByText("更多示例与模板").click();
  await button("编辑云效工作项").click();
  await modal.getByText("请选择要绑定的待办。").waitFor();
  assert.equal(await button("预览操作").isDisabled(), true);
  await bindTask(modal);
  const trigger = modal.getByRole("combobox", {name:"触发方式"});
  assert.equal(await trigger.getAttribute("value"), "manual");
  assert.equal(await trigger.isDisabled(), true);
  const link = modal.getByLabel("云效需求、任务或缺陷链接");
  await link.fill(url + "?unexpected");
  await modal.getByLabel("状态标签").fill("进行中");
  assert.equal(await button("预览操作").isDisabled(), true);
  await link.fill(url);
  await addStep(2,"编辑云效工作项");
  const second = modal.getByRole("region", {name:"操作 2"});
  await second.getByLabel("云效需求、任务或缺陷链接").fill(url);
  const choose = async name => {
    await second.getByRole("combobox", {name:"云效字段"}).click();
    await modal.getByRole("option", {name,exact:true}).click();
  };
  await choose("登记工时（分钟）");
  await second.getByLabel("工时登记日").fill("2026-12-27");
  await second.getByLabel("登记工时（分钟）", {exact:true}).fill("1.5");
  assert.equal(await button("预览操作").isDisabled(), true);
  await second.getByLabel("登记工时（分钟）", {exact:true}).fill("35");
  await button("预览操作").click();
  await modal.getByText("工时登记日 · 2026-12-27").waitFor();
  await modal.getByText("35 分钟", {exact:true}).waitFor();
  await button("返回修改").click();
  await choose("发布评论");
  assert.equal(await second.getByLabel("工时登记日").count(), 0);
  const comment = second.getByRole("textbox", {name:"发布评论"});
  assert.equal(await comment.inputValue(), "");
  await comment.fill("开始联调");
  await fits("yunxiao-form");
  await button("预览操作").click();
  await modal.getByText("Chrome · 发布评论").waitFor();
  await button("保存并执行本次").waitFor();
  await modal.getByText(/不再逐步确认/).waitFor();
  await fits("yunxiao-review");
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const saved = await data();
  assert.deepEqual([saved.permissionReads, saved.profileReads ?? 0, saved.preflights, saved.pluginWrites, saved.starts], [0,0,[],[],[]]);
  const {rule, expectedTask, expectedRevision} = saved.writes[0];
  assert.deepEqual([rule.taskId, expectedTask.id, expectedRevision, rule.trigger, rule.offsetMinutes], ["local","local",null,"manual",0]);
  assert.deepEqual(rule.steps.map(s => [s.kind,s.via,s.confirm,s.url,s.field,s.text,s.target]), [
    ["yunxiaoEdit","chrome",true,url,"status","进行中",""], ["yunxiaoEdit","chrome",true,url,"comment","开始联调",""]
  ]);
  assert.equal(saved.writes[0].executionId, undefined);
  const card = modal.getByRole("article");
  await card.getByText(url, {exact:true}).waitFor();
  assert.deepEqual(await card.getByRole("listitem").allTextContents(), ["1. 状态：进行中", "2. 发布评论：开始联调"]);
  await card.getByText(/公开发布，可能通知相关人员/).waitFor();
  await fits("yunxiao-saved");
  const together = button("授权并执行本次");
  await together.click({trial:true});
  await together.evaluate(el => { el.click(); el.click(); });
  await modal.getByText(/已授权本次执行/).waitFor();
  const batch = await data();
  assert.equal(batch.starts.length, 1);
  assert.deepEqual(batch.starts[0].expected, rule);
  assert.match(batch.starts[0].executionId, /^[a-f0-9]{32}$/);
  assert.deepEqual(batch.decisions, []);
  await button("操作").click();
  await button("手动执行").click();
  const approve = button("确认写入云效");
  await approve.waitFor();
  await modal.getByText("请重新核对云效操作和预览。").waitFor();
  await assertBlockedAfterGuard(page,approve);
  assert.deepEqual((await data()).decisions, []);
  const detail = "通过 Chrome 编辑云效工作项 · 修改状态\n" + url + "\n进行中";
  await page.evaluate(detail => {
    const f = window.automationFixture;
    f.acceptDecision = true;
    Object.assign(f.runs[0], {detail, foregroundAvailable:true, backgroundOnlyAvailable:true,
      flowOffer:{token:"a".repeat(32),steps:["第 1 步 · 修改状态","第 2 步 · 发布评论"]}});
  },detail);
  await button("刷新执行中心").click();
  await modal.getByText(/通过 Chrome 编辑云效工作项 · 修改状态/).waitFor();
  assert.equal(await button("确认执行 2 步").count(), 0);
  assert.equal(await modal.locator(".input-options").count(), 0);
  await fits("yunxiao-confirm");
  await approve.click({trial:true});
  // The first click arrives before the focus refresh. A changed preview cancels it.
  const clickOnReturn = () => approve.evaluate(el => {
    const f = window.automationFixture;
    f.holdList = true;
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    return Promise.resolve().then(() => {
      if (el.disabled || f.holdList) throw Error("稳定确认卡无法接受首击");
      el.click(); el.click();
      if (f.decisions.length) throw Error("刷新结束前不应提交确认");
    });
  });
  await clickOnReturn();
  await page.evaluate(() => {
    const f = window.automationFixture;
    f.runs[0].detail += "（已变化）";
    f.releaseList();
  });
  await modal.getByText(/（已变化）/).waitFor();
  assert.deepEqual((await data()).decisions, []);
  await page.evaluate(detail => window.automationFixture.runs[0].detail = detail, detail);
  await button("刷新执行中心").click();
  await modal.getByText(/（已变化）/).waitFor({state:"hidden"});
  await approve.click({trial:true});
  await clickOnReturn();
  await page.evaluate(() => window.automationFixture.releaseList());
  await modal.getByText("已确认", {exact:true}).waitFor();
  const nextDetail = "通过 Chrome 编辑云效工作项 · 发布评论\n" + url + "\n开始联调";
  await page.evaluate(detail => {
    const f = window.automationFixture;
    Object.assign(f.runs[0], {status:"succeeded",output:"已更新状态"});
    f.runs.push({...f.runs[0],id:2,stepIndex:1,status:"pending",detail,output:""});
  },nextDetail);
  await button("刷新执行中心").click();
  await modal.getByText("已更新状态").waitFor();
  assert.deepEqual((await data()).decisions, [{id:1,approve:true,expectedDetail:detail}]);
  await button("跳过").click();
  await modal.getByText("已跳过", {exact:true}).waitFor();
  assert.deepEqual((await data()).decisions.at(-1), {id:2,approve:false,expectedDetail:nextDetail});
  await button("操作").click();
  await button("编辑").click();
  const secondUrl = second.getByLabel("云效需求、任务或缺陷链接");
  await secondUrl.fill(url + "0");
  await button("预览操作").click();
  await button("保存并启用").waitFor();
  assert.equal(await button("保存并执行本次").count(), 0);
  await button("返回修改").click();
  await secondUrl.fill(url);
  await button("预览操作").click();
  const saveAndRun = button("保存并执行本次");
  await saveAndRun.click({trial:true});
  await saveAndRun.evaluate(el => { el.click(); el.click(); });
  await modal.getByText(/操作已保存，已请求本次执行/).waitFor();
  const executed = await data();
  assert.equal(executed.writes.length, 2);
  assert.deepEqual(executed.writes[1].expected, rule);
  assert.deepEqual(executed.writes[1].rule.steps, rule.steps);
  assert.equal(executed.writes[1].expectedRevision, null);
  assert.deepEqual(executed.writes[1].expectedTask, expectedTask);
  assert.match(executed.writes[1].executionId, /^[a-f0-9]{32}$/);
  assert.notEqual(executed.writes[1].executionId, batch.starts[0].executionId);
  assert.equal(executed.starts.length, 2);
  assert.equal(executed.starts[1].executionId, undefined);
  assert.equal(executed.decisions.length, 2);
  await button("关闭执行中心").click();
  assert.equal(await input.inputValue(), prompt);
}

async function exerciseBuiltins(page, modal, button, fits) {
  const state = () => page.evaluate(() => window.automationFixture);
  await page.evaluate(() => Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable:true }));
  await button("更多设置").click();
  await button("执行中心").click();
  await button("模板").click();
  const cards = modal.getByRole("region", {name:"内置操作模板"});
  await cards.waitFor();
  assert.equal(await cards.getByRole("button").count(), 3);
  const doc = cards.getByRole("button", {name:/追加飞书正文/});
  await page.clock.fastForward(900);
  const hint = modal.getByText(/应用设置 → AI 助手/);
  await hint.waitFor();
  assert.equal(await doc.getByText("需要 AI").count(), 0);
  assert.equal(await cards.getByText("需要 AI", {exact:true}).count(), 2);
  assert.ok(await hint.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest(".panel-scroll").getBoundingClientRect().bottom));
  await fits("builtin-first");
  await page.evaluate(()=>{
    window.automationFixture.prefsError=true;
    window.dispatchEvent(new Event("smart-prefs-changed"));
  });
  await modal.getByText(/暂时无法确认 AI 配置/).waitFor();
  await page.evaluate(()=>{
    window.automationFixture.prefsError=false;
    Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"mock",revision:1});
    window.todoFixture.credential=true;
    window.dispatchEvent(new Event("smart-prefs-changed"));
  });
  await hint.waitFor({state:"detached"});
  assert.equal(await cards.getByText("需要 AI").count(),0);
  assert.equal((await state()).aiSettingsReads,0);
  await fits("builtin-configured");
  await doc.click();
  await modal.getByText(/插件已启用/).waitFor();
  assert.deepEqual((await state()).plugins, {desktop:true,session:false,feishu:true});
  await doc.click();
  const channel = modal.getByRole("combobox", {name:"写入方式"});
  await channel.waitFor();
  await bindTask(modal);
  assert.equal(await channel.getAttribute("value"), "chrome");
  assert.equal(await modal.getByLabel("追加内容").inputValue(), "");
  await page.evaluate(()=>{
    window.todoFixture.aiConfig.enabled=false;
    window.dispatchEvent(new Event("smart-prefs-changed"));
  });
  await modal.getByLabel("飞书文档链接").fill("https://team.feishu.cn/docx/demo");
  assert.equal(await hint.count(),0);
  await modal.getByLabel("追加内容").fill("发布记录");
  await button("预览操作").click();
  await modal.getByText(/使用 Mac 上已登录飞书的 Chrome/).waitFor();
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  assert.equal((await state()).writes[0].rule.steps[0].via,"chrome");
  assert.equal((await state()).writes[0].rule.backgroundOnly, true);
  await button("后台预览").waitFor();
  await button("模板").click();
  const table = cards.getByRole("button",{name:/自定义填表/});
  await table.click();
  await modal.getByText(/插件已启用/).waitFor();
  await page.clock.fastForward(900);
  await fits("builtin-ready");
  await table.click();
  await channel.waitFor();
  assert.equal(await channel.getAttribute("value"), "chrome");
  assert.equal(await modal.getByLabel("按周选取待办").isChecked(),false);
  assert.equal(await modal.getByLabel("文档内标题").inputValue(), "");
  await hint.waitFor();
  await modal.getByLabel("会话指令").fill("保留我的指令");
  await page.evaluate(()=>{
    window.todoFixture.aiConfig.enabled=true;
    window.dispatchEvent(new Event("focus"));
  });
  await hint.waitFor({state:"detached"});
  assert.equal(await modal.getByLabel("会话指令").inputValue(),"保留我的指令");
  const f = await state();
  assert.deepEqual([f.writes.length,f.pluginWrites.length,f.proposals,f.starts,f.decisions,f.materialReads],[1,2,[],[],[],[]]);
}

async function exerciseFeishuDocument(page, modal, button, fits) {
  await page.evaluate(()=>window.automationFixture.plugins={desktop:false,session:false,feishu:true});
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await modal.getByText("更多示例与模板").click();
  await button("追加飞书正文").click();
  await modal.getByLabel("飞书文档链接").fill("https://team.feishu.cn/docx/example");
  await modal.getByLabel("追加内容").fill("变更记录 · {{待办.标题}}");
  await button("预览操作").click();
  await modal.getByText("追加至链接所指文档末尾").waitFor();
  await modal.getByText("变更记录 · BMS 联调").waitFor();
  await button("返回修改").click();
  await modal.getByLabel("定位标题").fill("发布记录");
  await button("预览操作").click();
  await modal.getByText("追加至「发布记录」章节末尾").waitFor();
  await fits("feishu-document");
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const state = await page.evaluate(()=>window.automationFixture);
  assert.deepEqual([state.proposals,state.materialReads,state.starts,state.decisions],[[],[],[],[]]);
  const {steps}=state.writes[0].rule;
  assert.equal(steps.length,1);
  assert.deepEqual([steps[0].kind,steps[0].app,steps[0].confirm,steps[0].text],
    ["feishuDocument","发布记录",true,"变更记录 · {{待办.标题}}"]);
}

async function exerciseFixedCells(page, modal, button, fits) {
  const data = () => page.evaluate(() => window.automationFixture);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.plugins.feishu=true;
    f.copies=[];
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{
      f.copies.push(text);
      if (f.denyCopy) throw Error("denied");
    }}});
  });
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await modal.getByText("更多示例与模板").click();
  await button("固定内容填表").click();
  await modal.getByLabel("飞书链接").fill("https://team.feishu.cn/wiki/example");
  await modal.getByLabel("固定内容",{exact:true}).fill(
    "本周工作|示例甲||接口联调|\n下周计划|示例乙||验证修复|\n本周工作|示例丙|||周五\n");
  await button("预览操作").click();
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const history=await page.evaluate(()=>{
    const f=window.automationFixture;
    f.runs=[{id:1,ruleId:f.rules[0].id,taskId:"local",name:"旧操作",stepIndex:0,status:"failed",
      scheduledAt:"2026-12-27 10:00",detail:"旧记录未写入",output:""}];
    return f.runs;
  });
  const summary=modal.getByText("逐格复制固定内容",{exact:true});
  const cells=modal.getByRole("button",{name:/^复制.*第 .* 列/});
  assert.equal(await cells.count(),0);
  await summary.press("Enter");
  const firstCopy=modal.getByRole("button",{name:"复制本周工作 · 第 1 行 · 第 1 列 · 项目名称",exact:true,disabled:false});
  await firstCopy.waitFor();
  assert.deepEqual(await cells.evaluateAll(nodes=>nodes.map(el=>el.getAttribute("aria-label"))),[
    "复制本周工作 · 第 1 行 · 第 1 列 · 项目名称","复制本周工作 · 第 1 行 · 第 3 列 · 工作内容/计划",
    "复制本周工作 · 第 2 行 · 第 1 列 · 项目名称","复制本周工作 · 第 2 行 · 第 4 列 · 任务完成时间",
    "复制下周计划 · 第 1 行 · 第 1 列 · 项目名称","复制下周计划 · 第 1 行 · 第 3 列 · 工作内容/计划",
  ]);
  await summary.evaluate(el=>el.scrollIntoView({block:"start"}));
  await fits("fixed-cells");
  assert.deepEqual((await data()).copies,[]);
  await firstCopy.press("Enter");
  await modal.getByText("已复制，请核对后自行使用").waitFor();
  assert.deepEqual((await data()).runs,history);
  await cells.nth(1).click();
  await cells.nth(3).click();
  await page.evaluate(()=>window.automationFixture.denyCopy=true);
  await cells.last().click();
  await modal.getByText(/选中结果手动复制/).waitFor();
  assert.deepEqual((await data()).runs,history);
  const value=modal.getByText("验证修复",{exact:true});
  await value.selectText();
  assert.equal(await value.evaluate(el=>getComputedStyle(el).userSelect),"text");
  assert.equal(await page.evaluate(()=>getSelection().toString()),"验证修复");
  await fits("fixed-cells-manual");
  await page.evaluate(()=>window.automationFixture.denyCopy=false);
  await cells.last().click();
  await modal.getByText("已复制，请核对后自行使用").waitFor();
  assert.deepEqual((await data()).runs,history);
  await button("执行记录").click();
  await modal.getByText("旧记录未写入").waitFor();
  assert.equal(await summary.count(),0);
  assert.equal(await modal.getByText("接口联调").count(),0);
  await page.evaluate(()=>{
    const f=window.automationFixture, saved=f.rules[0];
    f.rules=["甲\t乙","甲\r乙","甲\u2028乙","甲\u2029乙","甲\u0000乙","＝1","﹢1"].map((cell,i)=>({
      ...saved,id:"bad-"+i,steps:[{...saved.steps[0],text:"本周工作|正常|||\n下周计划|异常||"+cell+"|"}],
    }));
  });
  await button("操作").click();
  await summary.nth(6).waitFor();
  for (const item of await summary.all()) await item.click();
  assert.equal(await modal.getByText(/已停用复制/).count(),7);
  assert.equal(await cells.count(),0);
  const f=await data();
  assert.deepEqual(f.copies,["示例甲","接口联调","周五","验证修复","验证修复"]);
  assert.deepEqual([f.writes.length,f.starts,f.decisions,f.proposals,f.materialReads,f.runs],[1,[],[],[],[],history]);
}

async function exerciseChromeWeekly(page, modal, button, pick, fits) {
  const data = () => page.evaluate(() => window.automationFixture);
  const wiki = "https://team.feishu.cn/wiki/example";
  const rows = modal.locator(".preview-step");
  const save = button("保存并启用");
  await page.evaluate(()=>{
    window.automationFixture.plugins={desktop:false,session:true,feishu:true};
    window.automationFixture.acceptDecision=true;
    Object.defineProperty(navigator,"clipboard",{value:{
      writeText:async value=>{window.automationFixture.copied=value;},
    }});
  });
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await allowForeground(modal);
  await modal.getByText("更多示例与模板").click();
  await button("飞书周报").click();
  const channel=modal.getByRole("combobox",{name:"写入方式"});
  if (await channel.getAttribute("value") !== "chrome") await pick("写入方式", "Google Chrome（Mac）");
  assert.equal(await channel.getAttribute("value"),"chrome");
  assert.equal(await modal.getByRole("combobox",{name:"会话服务"}).getAttribute("value"),"provider");
  await modal.getByText(/应用设置 → AI 助手/).waitFor();
  await pick("会话服务","Codex CLI");
  assert.equal(await modal.getByText(/应用设置 → AI 助手/).count(),0);
  await pick("写入方式","飞书 CLI");
  await modal.getByText(/请先登录飞书 CLI/).waitFor();
  await pick("写入方式","Google Chrome（Mac）");
  await modal.getByText("Mac 上的 Chrome 设置").click();
  await modal.getByText(/手动开启.*Apple 事件/).waitFor();
  await modal.getByText(/先打开两个页面，入口页应只有一个可见的同名链接/).waitFor();
  await modal.getByText(/原生 HTML 表格/).waitFor();
  await fits("chrome-settings");
  const keywords=modal.getByLabel("待办标题关键词");
  assert.equal(await keywords.inputValue(),"");
  assert.equal(await modal.getByLabel("按周选取待办").isChecked(),true);
  await modal.getByLabel("参考日期").fill("2026-12-27");
  await modal.getByText(/2026-12-21 至 2026-12-27/).waitFor();
  await modal.getByText("范围内 4 条 · 匹配 4 条 · 排除 1 条").waitFor();
  await keywords.fill("无效回执");
  await modal.getByText(/待办预览不完整/).waitFor();
  await keywords.fill("慢请求");
  await page.waitForFunction(()=>!!window.automationFixture.replyMaterials);
  await keywords.fill("业务");
  await modal.getByText(/标题没有匹配「业务」/).waitFor();
  await button("清除关键词，按周选取").click();
  await modal.getByText("跟随匹配结果 · 已选 3 条").waitFor();
  await page.evaluate(()=>window.automationFixture.replyMaterials());
  await modal.getByText("跟随匹配结果 · 已选 3 条").click();
  await modal.getByLabel("预约").uncheck();
  await modal.getByText("仅用勾选项 · 已选 2 条").waitFor();
  await modal.getByLabel("BMS 联测").uncheck();
  await keywords.fill("联测");
  await modal.getByText(/有 1 条已勾选待办不在当前范围/).waitFor();
  await keywords.fill("BMS");
  await modal.getByText("仅用勾选项 · 已选 1 条").waitFor();
  await modal.getByText("仅用勾选项 · 已选 1 条").click();
  assert.equal(await modal.getByLabel("BMS 修复").isChecked(),true);
  assert.equal(await modal.getByLabel("BMS 联测").isChecked(),false);
  await modal.getByText("仅用勾选项 · 已选 1 条").scrollIntoViewIfNeeded();
  await fits("weekly-selection");
  await modal.getByLabel("补充资料").fill("已完成适配");
  await modal.getByLabel("文档内标题").fill("演示成员");
  const link=modal.getByLabel("飞书链接");
  for (const invalid of [wiki+"?foo=bar",wiki.replace("wiki","sheets")]) {
    await link.fill(invalid);
    await button("预览操作").click();
    await rows.last().getByText(/Chrome 需要不含参数/).waitFor();
    await assertBlockedAfterGuard(page,save);
    await button("返回修改").click();
  }
  await link.fill(wiki);
  await modal.getByLabel("文档内标题").fill("");
  await button("预览操作").click();
  await rows.last().getByText(/页面中唯一的表格/).waitFor();
  await button("返回修改").click();
  await modal.getByLabel("文档内标题").fill("演示成员");
  await button("预览操作").click();
  await rows.last().getByText("20261227-周报 · 演示成员").waitFor();
  await rows.last().getByText(/待办清单直接控制 Mac/).waitFor();
  await rows.first().getByText("仅用勾选项 · 已选 1 条").click();
  await rows.first().getByText("BMS 修复",{exact:true}).waitFor();
  assert.equal(await rows.first().getByText("BMS 联测",{exact:true}).count(),0);
  await rows.first().getByText("补充资料 · 已完成适配").waitFor();
  assert.equal(await rows.getByText("需确认").count(),2);
  await fits("chrome-review");
  const draft=await data();
  assert.deepEqual([draft.proposals,draft.parses,draft.writes,draft.starts,draft.decisions],[[],[],[],[],[]]);
  assert.deepEqual([draft.permissionReads,draft.desktopReads,draft.preflights],[0,0,[]]);
  assert.deepEqual(draft.materialReads.at(-1),{taskId:"local",date:"2026-12-27",keyword:"BMS"});
  await save.click();
  await modal.getByText("操作已保存").waitFor();
  const {rule}=(await data()).writes[0];
  assert.equal(rule.trigger,"manual");
  assert.deepEqual(rule.steps.map(s=>[s.kind,s.confirm,s.app,s.target,s.via]),[
    ["session",true,"codex","2026-12-27",undefined],
    ["feishuTable",true,"演示成员","{{周日}}-周报","chrome"],
  ]);
  assert.equal(rule.steps[1].url,wiki);
  assert.equal(rule.steps[0].source,"week");
  assert.deepEqual(rule.steps[0].sourceIds,["patch"]);
  assert.equal(rule.steps[0].material,"已完成适配");
  assert.equal(rule.steps[1].repo,"");
  await button("手动执行").click();
  await button("确认发送并新建会话").click();
  await modal.getByText("已确认",{exact:true}).waitFor();
  const rowsToCopy=[
    ["本周工作","接口联调","测试中","完成联调",""],
    ["下周计划","复测","","复测回归",""],
    ["本周工作","缺陷修复","","待确认","2026-12-25"],
  ];
  const output=JSON.stringify(rowsToCopy);
  // A failed table step and an unrelated task must not replace or mix rows.
  await page.evaluate(output=>{
    const f=window.automationFixture;
    f.runs.push({...f.runs[0],id:2,stepIndex:1,status:"failed",detail:"目标为画布，未写入"});
    Object.assign(f.runs[0],{status:"succeeded",output,
      detail:"已生成\n表格列与分区\n"+f.rules.find(r=>r.id===f.runs[0].ruleId).steps[1].field});
    f.runs.push({...f.runs[0],id:3,taskId:"another",output:JSON.stringify([["本周工作","另一个任务","","",""]])});
  },output);
  await button("刷新执行中心").click();
  await modal.getByText("目标为画布，未写入").waitFor();
  await modal.getByText(output,{exact:true}).waitFor();
  await modal.getByText(/不含分区名和表头/).waitFor();
  assert.equal((await data()).copied,undefined);
  assert.equal(await modal.locator(".copy-rows").count(),2);
  await button("复制本周工作（2 行）").click();
  await modal.getByText("已复制，请核对后自行使用").waitFor();
  assert.equal((await data()).copied,"接口联调\t测试中\t完成联调\t\n缺陷修复\t\t待确认\t2026-12-25");
  await button("复制下周计划（1 行）").click();
  const result=await data();
  assert.equal(result.copied,"复测\t\t复测回归\t");
  assert.equal(result.decisions.length,1);
  await exercisePastedGrid(modal, data);

  // An older receipt must not acquire the current template's column order.
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.runs[0].detail=f.runs[0].detail.replace("项目名称|项目阶段","项目阶段|项目名称");
  });
  await button("刷新执行中心").click();
  await modal.getByText(/已停用复制/).first().waitFor();
  assert.equal(await modal.locator(".copy-rows").count(),0);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.runs[0].detail=f.runs[0].detail.replace("项目阶段|项目名称","项目名称|项目阶段");
  });

  // A single unsafe or malformed row blocks the entire export, including
  // the raw-copy fallback. Never guess the intended dates, width or section.
  const bad=[
    ...["=1+1","＋1","\u200b=1"," @example","-1","@text","\tvalue","line\n2",'"quoted']
      .map(cell=>["下周计划","项目","",cell,""]),
    ["下周计划","项目","",""],["其他","项目","","",""],rowsToCopy[0],["本周工作",42,"","",""],
  ];
  await page.evaluate(({good,bad})=>{
    const f=window.automationFixture;
    f.runs=bad.map((row,i)=>({...f.runs[0],id:i+4,output:JSON.stringify([good,row])}));
  },{good:rowsToCopy[0],bad});
  await button("刷新执行中心").click();
  await modal.getByText(/已停用复制/).first().waitFor();
  assert.equal(await modal.getByText(/已停用复制/).count(),bad.length);
  assert.equal(await modal.locator(".copy-rows").count(),0);
  assert.equal(await button("复制结果").count(),0);
  assert.equal((await data()).copied,result.copied);
}

async function exerciseMaterialFallback(page, modal, button, fits) {
  const data = () => page.evaluate(() => window.automationFixture);
  const save = button("保存并启用");
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.plugins.session=true;
    f.rules=[{id:"older",name:"旧周报",taskId:"local",enabled:true,trigger:"manual",offsetMinutes:0,
      steps:[{kind:"session",app:"codex",field:"业务",target:"2026-12-27",text:"整理材料",confirm:true}]}];
  });
  await button("更多设置").click();
  await button("执行中心").click();
  await button("操作").click();
  await button("编辑").click();
  const empty=modal.getByText(/标题没有匹配「业务」。\s*可手动补充资料/);
  await empty.waitFor();
  await empty.scrollIntoViewIfNeeded();
  await fits("empty-week");
  await button("预览操作").click();
  await empty.waitFor();
  await modal.locator("footer button.primary:enabled").waitFor();
  await button("返回修改").click();
  await modal.getByLabel("补充资料").fill("上周完成联调");
  await button("预览操作").click();
  await modal.getByText(/当前仅使用补充资料/).waitFor();
  await modal.getByText("补充资料 · 上周完成联调").waitFor();
  await save.click();
  await modal.getByText("操作已保存").waitFor();
  const legacy=(await data()).writes[0].rule.steps[0];
  assert.equal(legacy.source,undefined);
  assert.equal(legacy.field,"业务");
  assert.equal(legacy.material,"上周完成联调");
  await button("编辑").click();
  await modal.getByLabel("待办标题关键词").fill("");
  assert.equal(await modal.getByLabel("按周选取待办").isChecked(),false);
  await modal.getByLabel("补充资料").fill("{{待办.标题}}");
  await button("预览操作").click();
  await modal.getByRole("alert").filter({hasText:/补充资料限 2000 字/}).waitFor();
  await assertBlockedAfterGuard(page,save);
  await button("返回修改").click();
  await modal.getByLabel("补充资料").fill("仅整理手动资料");
  await button("预览操作").click();
  await modal.getByText("不读取其他待办").waitFor();
  await save.click();
  await modal.getByText("操作已保存").waitFor();
  const state=await data();
  assert.ok(state.materialReads.every(query=>query.keyword==="业务"));
  const manual=state.writes[1].rule.steps[0];
  assert.deepEqual([manual.source,manual.sourceIds,manual.field,manual.material],[undefined,undefined,"","仅整理手动资料"]);
  assert.deepEqual([state.starts,state.proposals,state.decisions],[[],[],[]]);
}

async function exerciseSessions(page, modal, button, pick, fits) {
  const data = () => page.evaluate(() => window.automationFixture);
  const session = {kind:"session",app:"codex",field:"",target:"",text:"整理以下资料：{{上一步.结果}}",confirm:true};
  const sheet = {kind:"feishuTable",repo:"",app:"演示成员",target:"{{周日}}-周报",text:"",confirm:true,
    url:"https://team.feishu.cn/wiki/example",field:"项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划"};
  const save = button("保存并启用");
  const rows = modal.locator(".preview-step");
  await page.evaluate(()=>{
    Object.assign(window.automationFixture.plugins,{session:true,feishu:true});
    window.todoFixture.credential=true;
    Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"example"});
  });
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await modal.getByText("更多示例与模板").click();
  await button("飞书周报").click();
  const preferred = await page.evaluate(() => navigator.platform.startsWith("Mac") ? "chrome" : "cli");
  assert.equal(await modal.getByRole("combobox",{name:"写入方式"}).getAttribute("value"),preferred);
  if (preferred !== "chrome") await pick("写入方式","Google Chrome（Mac）");
  await pick("写入方式","飞书 CLI");
  assert.equal(await modal.getByRole("combobox",{name:"会话服务"}).getAttribute("value"),"provider");
  assert.equal((await data()).aiSettingsReads,0,"weekly draft defaults must not inspect Keychain");
  await pick("会话服务","Codex CLI");
  await modal.getByLabel("待办标题关键词").fill("BMS");
  await modal.getByLabel("参考日期").fill("2026-12-31");
  await modal.getByLabel("飞书链接").fill(sheet.url);
  await modal.getByLabel("文档内标题").fill(sheet.app);
  await modal.getByLabel("列名（按表格顺序）").fill("项目名称|项目名称");
  await fits("session-editor");
  await button("预览操作").click();
  await rows.last().getByText(/组内名称不能重复/).waitFor();
  await assertBlockedAfterGuard(page,save);
  await button("返回修改").click();
  await modal.getByLabel("列名（按表格顺序）").fill(sheet.field.split("\n")[0]);
  await button("预览操作").click();
  await rows.first().getByText(/Codex CLI · 2026-12-31/).waitFor();
  await rows.last().getByText("20270103-周报 · 演示成员").waitFor();
  assert.equal(await rows.getByText("需确认").count(),2);
  assert.equal(await rows.getByText("执行时检查").count(),2);
  await fits("session-review");
  const preview=await data();
  assert.deepEqual([preview.starts,preview.decisions,preview.writes,preview.proposals,preview.preflights],[[],[],[],[],[]]);
  await save.click();
  await modal.getByText("操作已保存").waitFor();
  const [first,last]=(await data()).writes[0].rule.steps;
  assert.equal(Object.hasOwn(last,"via"),false);
  assert.equal(first.kind,"session");
  assert.equal(first.app,"codex");
  assert.equal(first.field,"BMS");
  for (const [key,value] of Object.entries(sheet)) assert.equal(last[key],value,key);
  assert.equal(first.confirm && last.confirm,true);
  await page.evaluate(()=>window.automationFixture.acceptDecision=true);
  await button("手动执行").click();
  await button("确认发送并新建会话").click();
  await modal.getByText("已确认",{exact:true}).waitFor();
  const diff="演示成员 · 工作表 1\n本周工作 · BMS 联调";
  // Even a well-shaped desktop token must not approve a table write.
  await page.evaluate(detail=>{
    const f=window.automationFixture;
    f.runs=[{...f.runs[0],id:2,status:"pending",stepIndex:1,detail,
      flowOffer:{steps:["第 2 步 · 写入","第 3 步 · 通知"],token:"b".repeat(32)}}];
  },diff);
  await button("刷新执行中心").click();
  await button("确认写入飞书").waitFor();
  assert.equal(await button("确认执行 2 步").count(),0);
  assert.equal((await data()).decisions.length,1);
  await fits("session-diff");
  await button("确认写入飞书").click();
  await modal.getByText("已确认",{exact:true}).waitFor();
  assert.deepEqual((await data()).decisions,[{id:1,approve:true,expectedDetail:"codex"},{id:2,approve:true,expectedDetail:diff}]);
  await button("操作").click();
  await button("添加操作").click();
  const reader={kind:"appRead",app:"笔记",target:"正文",text:"",confirm:true};
  await page.evaluate(steps=>{
    const f=window.automationFixture;
    f.permission={state:"granted",detail:""};
    f.proposal={name:"按来源整理",trigger:"manual",offsetMinutes:0,steps};
  },[reader,session,sheet]);
  await modal.getByLabel("描述自动化需求").fill("读取指定应用的正文，交给新会话整理并填表");
  await button("AI 生成").click();
  await button("确认发送并起草").click();
  await rows.first().getByText("已就绪").waitFor();
  await rows.nth(1).getByText(/会发送上一步读取的控件原文/).waitFor();
  await rows.last().getByText("20270103-周报 · 演示成员").waitFor();
  assert.deepEqual((await data()).preflights,[{steps:[{kind:"appRead",app:"笔记",target:"正文"}]}]);
  await button("返回修改").click();
  await button("移除第 2 步").click();
  await button("预览操作").click();
  await rows.last().getByText(/填写飞书表格的上一步/).waitFor();
  await assertBlockedAfterGuard(page,save);
  assert.equal((await data()).writes.length,1);
  await fits("session-missing");
}

async function exercisePlugins(page, modal, button, fits) {
  const plugin = name => modal.getByRole("checkbox",{name,exact:true});
  const data = () => page.evaluate(()=>window.automationFixture);
  await button("更多设置").click();
  await button("执行中心").click();
  await button("插件").click();
  assert.equal(await plugin("桌面操作").isChecked(),true);
  assert.equal(await plugin("新建会话").isChecked(),false);
  assert.equal(await plugin("飞书表格").isChecked(),false);
  await plugin("桌面操作").click();
  await modal.getByText("桌面操作已停用",{exact:true}).waitFor();
  assert.equal(await plugin("桌面操作").isChecked(),false);
  assert.deepEqual((await data()).pluginWrites,[{
    expected:{desktop:true,session:false,feishu:false},plugins:{desktop:false,session:false,feishu:false},
  }]);
  await plugin("飞书表格").click();
  await modal.getByText(/直接追加正文无需启用/).waitFor();
  await fits("plugins");
  // The UI must not apply a stale toggle if another window changed the settings.
  await page.evaluate(()=>window.automationFixture.plugins.feishu=false);
  await plugin("新建会话").click();
  await modal.getByText("插件设置已变化").waitFor();
  assert.equal(await plugin("新建会话").isChecked(),false);
  assert.equal(await plugin("飞书表格").isChecked(),false);
  await button("操作").click();
  await button("添加操作").click();
  await allowForeground(modal);
  await bindTask(modal);
  await modal.getByText("更多示例与模板").click();
  await modal.getByText(/使用周报前/).waitFor();
  assert.equal(await button("自定义填表").isDisabled(),true);
  assert.equal(await button("飞书周报").isDisabled(),true);
  assert.equal(await button("新建会话").count(),0);
  await modal.getByLabel("描述自动化需求").fill("截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」");
  await button("本机解析").click();
  await modal.getByRole("alert").filter({hasText:/桌面操作/}).waitFor();
  await assertBlockedAfterGuard(page,button("保存并启用"));
  await button("返回修改").click();
  assert.equal(await button("选应用").count(),0);
  const loaded=await page.evaluate(()=>performance.getEntriesByType("resource").map(entry=>entry.name));
  assert.equal(loaded.some(url=>/Automation(Desktop|Session|Materials)\.vue/.test(url)),false);
  const snapshot=await data();
  assert.deepEqual([snapshot.permissionReads,snapshot.preflights,snapshot.writes,snapshot.starts,snapshot.materialReads],[0,[],[],[],[]]);
}

async function exerciseWorkflow(page, modal, button, pick, fits) {
  const rows=modal.locator(".preview-step");
  const save=button("保存并启用");
  const ready={ready:true,app:"",detail:"可用",choices:[]};
  const later={...ready,ready:false,deferred:true,detail:"尚未出现"};
  const plan=[{kind:"appWait",app:"笔记",target:"正文"},
    {kind:"appRead",app:"笔记",target:"正文"},{kind:"appFill",app:"表单",target:"姓名"}];
  await page.evaluate(report=>{
    const f=window.automationFixture;
    f.permission={state:"granted",detail:""};
    f.report=report;
  },[later,later,ready]);
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await modal.getByText("更多示例与模板").click();
  await button("跨应用").click();
  await button("本机解析").click();
  await rows.first().getByText("执行时检查").waitFor();
  await rows.nth(1).getByText(/将保存在本机执行记录/).waitFor();
  assert.equal(await rows.last().locator(".sample").textContent(),"{{上一步.结果}}");
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights),[{steps:plan}]);
  await button("保存并排队").waitFor();
  await modal.locator("footer button.primary:enabled").waitFor();
  await fits("workflow-wait");
  await save.click();
  await modal.getByText("操作已保存").waitFor();
  await button("手动执行").click();
  await button("逐步检查并执行").waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.starts),[]);
  await button("逐步检查并执行").click();
  await modal.getByText("已请求手动执行，请核对步骤").waitFor();
  const {starts,writes,decisions}=await page.evaluate(()=>window.automationFixture);
  assert.deepEqual([starts.length,writes.length,decisions],[1,1,[]]);
  assert.equal(writes[0].rule.backgroundOnly, true);

  // The older AI text action cannot forward a desktop read without the new session approval.
  await button("操作").click();
  await button("编辑").click();
  await pick("第 3 步操作","AI 生成内容");
  const edit=modal.getByRole("region",{name:"操作 3"});
  await edit.getByText("插入变量").click();
  assert.equal(await edit.getByText("上一步.结果",{exact:true}).count(),0);
  await edit.getByLabel("AI 提示词").fill("{{上一步.结果}}");
  await page.evaluate(()=>window.automationFixture.report=undefined);
  await button("预览操作").click();
  await rows.last().getByText(/仅可用于填写或条件判断/).waitFor();
  await assertBlockedAfterGuard(page,save);
  assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),1);
}

async function exerciseActionPicker(page, modal, button, pick, addStep, fits) {
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await allowForeground(modal);
  await button("手动编排").click();
  const trigger=modal.getByRole("combobox",{name:"第 1 步操作"});
  const search=modal.getByLabel("筛选操作");
  await trigger.click();
  await search.fill("无此动作");
  await modal.getByText("没有匹配的操作").waitFor();
  await search.press("Enter");
  assert.equal(await trigger.getAttribute("value"),"openUrl");
  await search.fill("双击");
  await modal.getByRole("option",{name:"前台双击"}).waitFor();
  assert.deepEqual(await modal.getByRole("option").allInnerTexts(),["前台双击"]);
  await search.fill("窗口");
  await modal.getByRole("option",{name:"移动窗口"}).waitFor();
  await fits("action-picker");
  await search.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"),"false");
  await trigger.click();
  await search.fill("写入剪贴板");
  await search.press("Enter");
  const first=modal.getByRole("region",{name:"操作 1"});
  assert.equal(await first.getByLabel("应用名称").count(),0);
  await first.getByLabel("剪贴板文本").fill("仅供测试");
  await button("预览操作").click();
  await modal.getByText(/覆盖系统剪贴板/).waitFor();
  assert.equal(await page.evaluate(()=>window.automationFixture.permissionReads),0);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights),
    [{steps:[{kind:"appClipboardSet",app:"",target:""}]}]);
  await button("返回修改").click();
  await page.evaluate(()=>window.automationFixture.permission={state:"granted",detail:""});
  await pick("第 1 步操作","启动应用");
  await first.getByLabel("应用名称").fill("项目管理");
  await addStep(2,"调整窗口大小");
  const second=modal.getByRole("region",{name:"操作 2"});
  await second.getByLabel("应用名称").fill("项目管理");
  await second.getByLabel("窗口宽高").fill("1024,768");
  assert.equal(await second.getByText("插入变量").count(),0);
  assert.equal(await modal.getByRole("button",{name:"选控件"}).count(),0);
  await addStep(3,"拖拽控件");
  const third=modal.getByRole("region",{name:"操作 3"});
  await third.getByLabel("应用名称").fill("项目管理");
  await third.getByLabel("起点控件").fill("#source");
  await third.getByLabel("拖到哪个控件").fill("#dest");
  await third.getByText(/前台操作/).scrollIntoViewIfNeeded();
  await fits("action-drag");
  await addStep(4,"点击通知按钮");
  const fourth=modal.getByRole("region",{name:"操作 4"});
  await fourth.getByLabel("应用名称").fill("项目管理");
  await fourth.getByLabel("通知标题").fill("待审核");
  await fourth.getByLabel("按钮名称").fill("查看");
  assert.equal(await fourth.getByRole("button",{name:"选控件"}).count(),0);
  await button("预览操作").click();
  const rows=modal.locator(".preview-step");
  await rows.last().getByText(/已就绪/).waitFor();
  assert.equal(await rows.getByText("需确认",{exact:true}).count(),4);
  await rows.nth(2).getByText(/前台操作/).scrollIntoViewIfNeeded();
  await fits("action-review");
  assert.deepEqual(await modal.locator("footer button").allInnerTexts(),["保存并启用"]);
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const {preflights,writes,starts,decisions}=await page.evaluate(()=>window.automationFixture);
  const steps=[{kind:"appLaunch",target:""},{kind:"appResizeWindow",target:""},
    {kind:"appDrag",target:"#source"},{kind:"appNotificationAction",target:"待审核"}].map(step=>({...step,app:"项目管理"}));
  assert.deepEqual(preflights.at(-1),{steps});
  assert.deepEqual([writes.length,starts,decisions],[1,[],[]]);
  assert.deepEqual(writes[0].rule.steps.map(({kind,app,target,text,confirm})=>({kind,app,target,text,confirm})),
    steps.map((step,i)=>({...step,text:["","1024,768","#dest","查看"][i],confirm:true})));
}

async function exerciseControlStates(page, modal, button, addStep, fits) {
  const steps=[
    {kind:"appExpand",app:"项目管理",target:"筛选"},
    {kind:"appCheckOn",app:"项目管理",target:"仅显示我的任务"},
    {kind:"appCollapse",app:"项目管理",target:"筛选"},
    {kind:"appCheckOff",app:"项目管理",target:"#archived"},
  ];
  await page.evaluate(()=>window.automationFixture.permission={state:"granted",detail:""});
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await allowForeground(modal);
  await modal.getByText("更多示例与模板").click();
  await button("勾选").click();
  await button("本机解析").click();
  const rows=modal.locator(".preview-step");
  await rows.nth(2).getByText("已就绪").waitFor();
  assert.deepEqual(await rows.locator("strong").allInnerTexts(),
    ["1. 展开应用控件","2. 勾选应用控件","3. 收起应用控件"]);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights),[{steps:steps.slice(0,3)}]);
  await modal.getByText(/目标状态时不会重复操作/).waitFor();
  await button("返回修改").click();
  await addStep(4,"取消勾选应用控件");
  const last=modal.getByRole("region",{name:"操作 4"});
  await last.getByLabel("应用名称").fill("项目管理");
  await last.getByRole("button",{name:"选控件"}).click();
  await button("#archived").click();
  assert.equal(await modal.getByText("执行前需确认",{exact:true}).count(),4);
  assert.equal(await modal.getByRole("group",{name:"操作步骤"}).locator("textarea,input[type=checkbox]").count(),0);
  await fits("control-states-editor");
  await button("预览操作").click();
  await rows.last().getByText("已就绪").waitFor();
  assert.equal(await rows.getByText("需确认",{exact:true}).count(),4);
  assert.deepEqual(await modal.locator("footer button").allInnerTexts(),["保存并启用"]);
  await modal.locator("footer button.primary:enabled").waitFor();
  await fits("control-states-preview");
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const {preflights,targetReads,writes,starts,decisions}=await page.evaluate(()=>window.automationFixture);
  assert.deepEqual(preflights.at(-1),{steps});
  assert.deepEqual(targetReads,[{app:"项目管理",kind:"appCheckOff"}]);
  assert.deepEqual([writes.length,starts,decisions],[1,[],[]]);
  assert.deepEqual(writes[0].rule.steps.map(({kind,app,target,text,confirm})=>({kind,app,target,text,confirm})),
    steps.map(step=>({...step,text:"",confirm:true})));
  await button("存为模板").click();
  await allowForeground(modal);
  await button("预览操作").click();
  await button("保存模板").click();
  await button("套用").waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.writes[1].rule.steps),writes[0].rule.steps);

  await page.evaluate(()=>{
    const f=window.automationFixture;
    window.todoFixture.credential=true;
    window.todoFixture.aiConfig.enabled=true;
    f.proposal={name:"核对选项",trigger:"manual",offsetMinutes:0,steps:f.rules[0].steps};
    f.problem={target:"#archived",detail:"无法核实目标状态"};
  });
  await button("操作").click();
  await button("添加操作").click();
  await allowForeground(modal);
  await modal.getByLabel("描述自动化需求").fill("展开筛选，勾选仅显示我的任务，收起筛选，取消勾选 #archived");
  await button("AI 生成").click();
  await button("确认发送并起草").click();
  await rows.last().getByText("无法核实目标状态").waitFor();
  await assertBlockedAfterGuard(page,button("保存并启用"));
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights.at(-1)),{steps});
  assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),2);
}

const safariSteps=[
  {kind:"appFill",app:"Safari",target:"#entry"},
  {kind:"appClick",app:"Safari",target:"#check"},
];
async function proposeDesktopPlan(page, modal, button, mixed=false) {
  const empty={confirm:true,text:"",url:"",field:"",app:"",target:"",projectId:"",typeId:"",assignee:"",pipelineId:"",repo:"",tag:""};
  const steps=[{...empty,...safariSteps[0],text:"TL-080"},{...empty,...safariSteps[1]}];
  if (mixed) {
    steps[1].target="";
    steps.splice(1,0,{...empty,kind:"openUrl",url:"https://example.org/"});
  }
  await page.evaluate(({steps,mixed})=>{
    window.todoFixture.credential=true;
    Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"example"});
    const f=window.automationFixture;
    f.permission={state:"granted",detail:""};
    f.holdPreflight=!mixed;
    f.proposal={name:"TL-080-AI-109",trigger:"manual",offsetMinutes:0,steps};
  },{steps,mixed});
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  await allowForeground(modal);
  const prompt=mixed ? "先填入 TL-080，打开网页，再点一下" : "手动执行，在 Safari 的 #entry 填入 TL-080，再点击 #check";
  await modal.getByLabel("描述自动化需求").fill(prompt);
  await button("AI 生成").click();
  await modal.locator("footer button.primary:enabled").waitFor();
  await button("确认发送并起草").evaluate(node=>{node.click();node.click();});
  const rows=modal.locator(".preview-step");
  await rows.nth(steps.length-1).waitFor();
  assert.equal(await rows.count(),steps.length);
  assert.equal(await button("预览操作").count(),0);
  assert.deepEqual(await modal.locator("footer button").allInnerTexts(),["保存并启用"]);
  await assertReachable(button("保存并启用"));
  await assertReachable(button("返回修改"));
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.proposals.map(({prompt,approved})=>({prompt,approved}))),
    [{prompt,approved:true}]);
  return rows;
}

async function exerciseTargetSuggestions(page, modal, button, fits) {
  await page.evaluate(()=>window.automationFixture.problem={
    target:"#entry",detail:"未找到目标控件",targets:["#entry-code","Entry 验收输入框"]});
  const rows=await proposeDesktopPlan(page,modal,button);
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  await page.evaluate(()=>window.automationFixture.resume());
  const suggestion=rows.first().getByRole("button",{name:"#entry-code"});
  await suggestion.click({trial:true});
  await rows.first().getByText("Safari · #entry").waitFor();
  assert.equal(await button("保存并启用").isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights),[{steps:safariSteps}]);
  await fits("target-suggestions");
  await suggestion.evaluate(node=>{node.click();node.click();});
  await rows.first().getByText("Safari · #entry-code").waitFor();
  await rows.last().getByText("Safari · #check").waitFor();
  await rows.first().getByText(/已就绪/).waitFor();
  assert.equal(await suggestion.count(),0);
  await button("保存并启用").click();
  await modal.getByText("操作已保存").waitFor();
  const {proposals,preflights,writes,parses}=await page.evaluate(()=>window.automationFixture);
  assert.equal(proposals.length,1);
  assert.equal(JSON.stringify(proposals).includes("#entry-code"),false);
  assert.deepEqual(parses,[]);
  assert.deepEqual(preflights,[{steps:safariSteps},{steps:[{...safariSteps[0],target:"#entry-code"},safariSteps[1]]}]);
  assert.deepEqual(writes[0].rule.steps.map(s=>s.target),["#entry-code","#check"]);
}

async function exerciseAiPreflight(page, modal, button, fits) {
  const rows=await proposeDesktopPlan(page,modal,button);
  const save=button("保存并启用");
  const probes=()=>page.evaluate(()=>window.automationFixture.preflights);
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  assert.equal(await rows.filter({hasText:"预检中"}).count(),2);
  assert.deepEqual(await probes(),[{steps:safariSteps}]);
  // Resolve after the initial 600 ms guard. The incoming report needs
  // its own protection against a click already headed for the footer.
  await assertBlockedAfterGuard(page,save);
  const {x,y,width,height}=await save.boundingBox();
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+1000));
  await page.evaluate(()=>window.automationFixture.resume());
  await rows.nth(1).getByText(/已就绪/).waitFor();
  // Pressing while locked must neither submit nor extend the transition guard.
  await page.clock.runFor(350);
  await page.mouse.click(x+width/2,y+height/2);
  assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),0);
  assert.equal(await save.isDisabled(),true);
  await page.clock.runFor(350);
  assert.equal(await save.isEnabled(),true);
  await page.clock.resume();
  assert.equal(await rows.filter({hasText:"已就绪"}).count(),2);
  assert.equal(await rows.filter({hasText:"需确认"}).count(),2);
  assert.match(await rows.first().innerText(),/#entry[\s\S]*TL-080/);
  assert.match(await rows.first().innerText(),/默认后台填写，不主动聚焦或切窗。无法核对目标时停止/);
  assert.match(await rows.last().innerText(),/#check/);
  await modal.locator("footer button.primary:enabled").waitFor();
  await fits("ai-preflight-ready");

  await page.evaluate(()=>window.automationFixture.permission={state:"denied",detail:"请授权。"});
  await button("重新检测").click();
  await rows.first().getByText(/待办清单缺少桌面操作权限/).waitFor();
  assert.equal(await rows.filter({hasText:"未就绪"}).count(),2);
  await assertBlockedAfterGuard(page,save);
  await fits("ai-preflight-denied");
  await page.evaluate(()=>window.automationFixture.permission={state:"granted",detail:""});
  await button("重新检测").click();
  await rows.first().getByText(/已就绪/).waitFor();

  await button("返回修改").click();
  await clickTwiceAtSamePoint(page,button("预览操作"),rows.last().getByText(/已就绪/));
  assert.equal(await save.isDisabled(),true);
  await modal.locator("footer button.primary:enabled").waitFor();
  assert.deepEqual(await probes(),Array(4).fill({steps:safariSteps}));
  assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),0);
  await save.evaluate(node=>{node.click();node.click();});
  await modal.getByText("操作已保存").waitFor();
  // The same position can now land on Delete in the rules list.
  await button("删除").evaluate(node=>node.click());
  assert.equal(await button("确认删除").count(),0);
  const {writes,starts,decisions,proposals,parses,proposal}=await page.evaluate(()=>window.automationFixture);
  assert.equal(writes.length,1);
  assert.equal(writes[0].rule.enabled,true);
  assert.deepEqual(writes[0].rule.steps,proposal.steps);
  assert.equal(proposals.length,1);
  assert.deepEqual([parses,starts,decisions],[[],[],[]]);

  await clickTwiceAtSamePoint(page,button("手动执行"),button("确认执行"));
  assert.deepEqual(await probes(),Array(5).fill({steps:safariSteps}));
  assert.equal(await page.evaluate(()=>window.automationFixture.starts.length),1);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[]);

  // One confirmation must not approve the next pending record.
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.runs=[1,2,3].map(id=>({...f.runs[0],id}));
  });
  await button("刷新执行中心").click();
  const approve=button("确认执行");
  await approve.nth(2).waitFor();
  await approve.first().click();
  await modal.getByText("模拟回执丢失").waitFor();
  await clickTwiceAtSamePoint(page,approve.first(),modal.getByText("执行成功",{exact:true}).nth(1));
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[3,2].map(id=>({id,approve:true,expectedDetail:"Safari"})));
  assert.equal(await approve.count(),1);

  await button("操作").click();
  await button("删除").click();
  await button("确认删除").evaluate(node=>node.click());
  assert.equal(await page.evaluate(()=>window.automationFixture.rules.length),1);
  await button("确认删除").click();
  await modal.getByText("已删除",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.rules),[]);
}

async function exerciseMixedDraft(page, modal, button, fits) {
  const rows=await proposeDesktopPlan(page,modal,button,true);
  const save=button("保存并启用");
  await rows.last().getByText(/待补全/).waitFor();
  await assertBlockedAfterGuard(page,save);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights),[{steps:[safariSteps[0]]}]);
  await rows.last().scrollIntoViewIfNeeded();
  await fits("ai-preflight-incomplete");
  await button("返回修改").click();
  await modal.getByLabel("控件名称").last().fill("#check");
  await page.evaluate(()=>window.automationFixture.problem={target:"#check",detail:"控件不可用"});
  await button("预览操作").click();
  await rows.last().getByText(/控件不可用/).waitFor();
  assert.match(await rows.first().innerText(),/已就绪/);
  assert.match(await rows.nth(1).innerText(),/打开网页/);
  assert.match(await rows.last().innerText(),/未就绪/);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights.at(-1)),{steps:safariSteps});
  await assertBlockedAfterGuard(page,save);

  const ready={ready:true,app:"Safari",detail:"可用",choices:[]};
  const later={...ready,ready:false,deferred:true,detail:"控件尚未出现"};
  const retry=async report=>{
    await page.evaluate(report=>window.automationFixture.report=report,report);
    await button("重新预检").click();
  };
  await retry([ready,later]);
  await rows.last().getByText(/执行时检查/).waitFor();
  await modal.locator("footer button.primary:enabled").waitFor();
  await retry([later,ready]);
  await rows.first().getByText(/未就绪/).waitFor();
  await assertBlockedAfterGuard(page,save);
  await retry([]);
  await modal.getByText(/预检结果不完整/).first().waitFor();
  await assertBlockedAfterGuard(page,save);
  assert.equal(await rows.filter({hasText:"已就绪"}).count(),0);

  await button("返回修改").click();
  await modal.getByLabel("启用操作").uncheck();
  await button("预览操作").click();
  await button("保存为停用").click();
  await modal.getByText("操作已保存").waitFor();
  const {writes,starts,decisions,proposals}=await page.evaluate(()=>window.automationFixture);
  assert.equal(writes.length,1);
  assert.equal(writes[0].rule.enabled,false);
  assert.equal(proposals.length,1);
  assert.deepEqual([starts,decisions],[[],[]]);
}

async function exercisePreviewPreflight(page, modal, button, fits) {
  const check=button("重新预检");
  const first=modal.locator(".preview-step").first();
  const calls=()=>page.evaluate(()=>window.automationFixture.preflights);
  const steps=[
    {kind:"appFill",app:"备忘录",target:"正文"},
    {kind:"appClick",app:"备忘录",target:"保存"},
  ];
  // Automatic checks receive only desktop identifiers. A future task can
  // still be scheduled if its application is not available at authoring time.
  await first.getByText(/待办清单缺少桌面操作权限/).waitFor();
  assert.deepEqual(await calls(),[{steps}]);
  await modal.locator("footer button.primary:enabled").waitFor();
  assert.ok(await button("保存并启用").isEnabled());
  await page.evaluate(()=>{
    window.automationFixture.permission={state:"granted",detail:""};
    window.dispatchEvent(new Event("focus"));
  });
  await modal.getByText("已授权",{exact:true}).waitFor();
  await first.getByText(/待办清单缺少桌面操作权限/).waitFor({state:"detached"});
  await first.getByText(/笔记工具/).waitFor();
  assert.deepEqual(await calls(),[{steps},{steps}]);

  // Rechecking permissions invalidates even a successful in-flight response.
  await page.evaluate(()=>window.automationFixture.holdPreflight=true);
  await check.evaluate(node=>{node.click();node.click();});
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  assert.equal((await calls()).length,3);
  assert.equal(await button("保存并启用").isDisabled(),true);
  await page.evaluate(()=>{
    window.automationFixture.problem={target:"正文",detail:"窗口已关闭"};
    window.dispatchEvent(new Event("focus"));
    window.automationFixture.resume();
  });
  await first.getByText("窗口已关闭").waitFor();
  assert.equal(await first.getByText(/已定位窗口和控件/).count(),0);
  await page.evaluate(()=>window.automationFixture.problem=undefined);
  await check.click();
  await first.getByText(/笔记工具/).waitFor();
  assert.equal(await modal.getByText(/已定位窗口和控件/).count(),2);
  assert.deepEqual(await calls(),Array(5).fill({steps}));
  assert.equal(await page.evaluate(()=>window.automationFixture.desktopReads),0);
  await first.scrollIntoViewIfNeeded();
  await fits("preflight-ready");
}

async function exerciseCandidateSelection(page, modal, button, fits) {
  const row=modal.getByRole("article").filter({hasText:"操作 备忘录"});
  await row.getByRole("button",{name:"存为模板"}).click();
  await allowForeground(modal);
  await page.evaluate(()=>window.automationFixture.problem={
    target:"正文",detail:"多个应用匹配，请选择目标应用。",choices:[
      {name:"笔记",identifier:"org.test.notes"},{name:"笔记",identifier:"org.test.notes.beta"}
    ]
  });
  await button("预览操作").click();
  const first=modal.locator(".preview-step").first();
  await first.getByText(/多个应用匹配/).waitFor();
  const candidate=first.getByRole("button",{name:/org\.test\.notes\.beta/});
  await candidate.scrollIntoViewIfNeeded();
  await fits("preflight-choices");
  const count=await page.evaluate(()=>window.automationFixture.preflights.length);
  await page.evaluate(()=>{
    window.automationFixture.problem=undefined;
    window.automationFixture.holdPreflight=true;
  });
  await candidate.click();
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  await first.getByText("org.test.notes.beta · 正文").waitFor();
  await modal.getByText("备忘录 · 保存").waitFor();
  assert.equal(await modal.getByText(/已定位窗口和控件/).count(),0);
  assert.equal(await page.evaluate(()=>window.automationFixture.preflights.length),count+1);
  assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),5);
  await page.evaluate(()=>window.automationFixture.resume());
  await first.getByText(/已定位窗口和控件/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.preflights.at(-1).steps[0]),
    {kind:"appFill",app:"org.test.notes.beta",target:"正文"});
  await button("保存模板").click();
  await modal.getByText("模板已保存").waitFor();
  const template=await page.evaluate(()=>window.automationFixture.writes.at(-1).rule);
  assert.equal(template.enabled,false);
  assert.equal(template.steps[0].app,"org.test.notes.beta");
  assert.equal(template.steps[0].target,"正文");
  await button("操作").click();
}

async function exerciseManualPreflight(page, modal, fits) {
  const startCount=()=>page.evaluate(()=>window.automationFixture.starts.length);
  // A step that does not use the desktop must not shift the reported error to the wrong step.
  const rule=await page.evaluate(()=>{
    const f=window.automationFixture;
    const rule=f.rules.find(r=>r.taskId && r.steps[0].kind==="appFill");
    rule.steps.splice(1,0,structuredClone(f.rules.find(r=>r.steps[0].kind==="draft").steps[0]));
    f.problem={target:"保存",detail:"窗口内未找到目标控件。若目标在网页中，当前未读到页面内容，请切到目标标签页再预检"};
    return rule;
  });
  await modal.getByRole("button",{name:"刷新执行中心"}).click();
  const row=modal.getByRole("article").filter({hasText:"操作 备忘录"});
  const run=row.getByRole("button",{name:"手动执行"});
  await row.getByText(/个人微信草稿/).waitFor();
  const valid={ready:true,app:"笔记",detail:"已就绪",choices:[]};
  for (const report of [
    [],
    [valid,{...valid,ready:"false"},valid],
    [valid,valid,{...valid,choices:[{name:"笔记",identifier:"org.test.notes"}]}],
    [valid,{...valid,ready:false,deferred:"true"},valid],
    [valid,{...valid,deferred:true},valid],
    [valid,{...valid,targets:["#wrong"]},valid],
    [valid,{...valid,ready:false,targets:["a","b","c","d","e"]},valid],
    [valid,{...valid,ready:false,targets:["#code",null]},valid],
  ]) {
    await page.evaluate(report=>window.automationFixture.report=report,report);
    await run.click();
    await modal.getByText(/预检结果不完整/).waitFor();
    assert.equal(await startCount(),1);
  }
  await page.evaluate(()=>window.automationFixture.report=undefined);
  await run.click();
  const warning=modal.getByRole("alert").filter({hasText:"第 3 步预检未通过"});
  await warning.waitFor();
  assert.match(await warning.innerText(),/当前未读到页面内容，请切到目标标签页再预检/);
  assert.ok(await warning.evaluate(el=>el.scrollHeight<=el.clientHeight+1),"预检失败说明应完整可见");
  await assertReachable(row.getByRole("button",{name:"编辑"}));
  await fits("preflight-blocked");
  const calls=await page.evaluate(()=>window.automationFixture.preflights);
  assert.deepEqual(calls.at(-1),{steps:[
    {kind:"appFill",app:"备忘录",target:"正文"},
    {kind:"appClick",app:"备忘录",target:"保存"},
    {kind:"appCheck",app:"日历",target:"日程"},
  ]});
  assert.equal(await startCount(),1);
  await page.evaluate(()=>{
    window.automationFixture.problem=undefined;
    window.automationFixture.holdPreflight=true;
  });
  await run.click();
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.rules.find(r=>r.taskId && r.steps[0].kind==="appFill").name+="（已更新）";
    f.resume();
  });
  await modal.getByText(/操作已更改，请重新核对/).waitFor();
  assert.equal(await startCount(),1);
  await page.evaluate(()=>window.automationFixture.holdPreflight=true);
  await run.click({trial:true});
  await run.evaluate(node=>{node.click();node.click();});
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  assert.equal(await page.evaluate(()=>window.automationFixture.preflights.length),calls.length+2);
  assert.equal(await startCount(),1);
  await page.evaluate(()=>window.automationFixture.resume());
  await modal.getByText("已请求手动执行，请核对步骤").waitFor();
  const {starts,decisions}=await page.evaluate(()=>({
    starts:window.automationFixture.starts,decisions:window.automationFixture.decisions
  }));
  assert.equal(starts.length,2);
  assert.deepEqual(starts.at(-1),{ruleId:rule.id,expected:{...rule,name:rule.name+"（已更新）"}});
  assert.deepEqual(decisions,[{id:1,approve:true,expectedDetail:"生成个人微信草稿，需自行发送 · BMS 联调"}]);
}

async function exerciseDeferredPreflight(page, modal, button, fits) {
  const setReport=report=>page.evaluate(report=>window.automationFixture.report=report,report);
  const startCount=()=>page.evaluate(()=>window.automationFixture.starts.length);
  const ready={ready:true,app:"笔记",detail:"可用",choices:[]};
  const later={...ready,ready:false,deferred:true,detail:"目标控件尚未出现"};
  const blocked={...ready,ready:false,deferred:false,detail:"目标控件不可用"};
  const row=modal.getByRole("article").filter({hasText:"操作 备忘录"});
  const run=row.getByRole("button",{name:"手动执行"});
  const proceed=row.getByRole("button",{name:"逐步检查并执行"});
  const before=await startCount();
  await page.evaluate(()=>window.automationFixture.runs.at(-1).status="skipped");
  await button("操作").click();
  await setReport([ready,later,ready]);
  await run.click();
  await proceed.waitFor();
  await assertReachable(proceed);
  await fits("preflight-deferred");
  assert.equal(await startCount(),before);

  // The user's choice never authorizes a missing first step or a hard failure.
  await setReport([later,later,ready]);
  await proceed.click();
  await modal.getByRole("alert").filter({hasText:"第 1 步"}).waitFor();
  assert.equal(await proceed.count(),0);
  assert.equal(await startCount(),before);
  await setReport([ready,later,blocked]);
  await run.click();
  await modal.getByRole("alert").filter({hasText:"目标控件不可用"}).waitFor();
  assert.equal(await proceed.count(),0);
  assert.equal(await startCount(),before);

  await setReport([ready,later,ready]);
  await run.click();
  await proceed.waitFor();
  await setReport([ready,later,later]);
  await proceed.click();
  await row.getByText(/第 3、4 步的控件/).waitFor();
  assert.equal(await startCount(),before);
  const checks=await page.evaluate(()=>window.automationFixture.preflights.length);
  await proceed.click();
  await modal.getByText("已请求手动执行，请核对步骤").waitFor();
  assert.equal(await page.evaluate(()=>window.automationFixture.preflights.length),checks+1);
  assert.equal(await startCount(),before+1);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[{id:1,approve:true,expectedDetail:"生成个人微信草稿，需自行发送 · BMS 联调"}]);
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
  await assertReachable(authorize);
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

async function exerciseCenterRecovery(page, modal, button, fits) {
  const openMenu=async () => {
    await button("更多设置").click();
    await button("执行中心").click();
  };
  const retry=button("重新打开执行中心");
  const nativeClose=()=>modal.evaluate(dialog=>dialog.close());
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.holdList=true;
    f.permission={state:"granted",detail:""};
    f.runs=[{id:1,ruleId:"original",taskId:"local",name:"TL-080-AI-111",scheduledAt:"2026-12-28 13:22",
      status:"unknown",stepIndex:0,detail:"桌面操作未能核实",output:"",permissionDenied:false}];
    const show=HTMLDialogElement.prototype.showModal;
    f.openAttempts=0;
    HTMLDialogElement.prototype.showModal=function(){
      if (this.matches(".actions-center")) {
        if (++f.openAttempts===1) throw new DOMException("模拟打开失败");
        if (f.openAttempts===2) return;
      }
      return show.call(this);
    };
  });
  await openMenu();
  await retry.waitFor();
  await assertReachable(retry);
  await retry.click();
  assert.equal(await page.evaluate(()=>window.automationFixture.openAttempts),2);
  await openMenu();
  await modal.getByText(/正在读取操作和执行记录/).waitFor();
  await page.evaluate(()=>window.automationFixture.releaseList());
  await modal.getByText("结果待核对",{exact:true}).waitFor();
  await fits("center-unknown");
  await nativeClose();
  await modal.waitFor({state:"detached"});
  await openMenu();
  await modal.getByText("结果待核对",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({state:"detached"});

  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.runs=[1,2,3].map(id=>({...f.runs[0],id,status:"pending",detail:"请核对应用、目标控件、操作正文"}));
    window.dispatchEvent(new Event("focus"));
  });
  // At this height the menu and first approval can have the same hit target.
  const viewport=page.viewportSize();
  await page.setViewportSize({...viewport,height:400});
  await button("更多设置").click();
  await clickTwiceAtSamePoint(page,button("执行中心"),button("确认执行").first());
  assert.equal(await button("确认执行").first().isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[]);
  await button("关闭执行中心").click();
  await page.setViewportSize(viewport);
  await button("查看待确认操作").click();
  await button("确认执行").first().waitFor();
  await button("操作").click();
  await button("添加操作").click();
  await allowForeground(modal);
  await bindTask(modal);
  const description=modal.getByLabel("描述自动化需求");
  const prompt="截止前 10 分钟，在「备忘录」的「正文」填入待办标题，点击「保存」";
  await description.fill(prompt);
  await nativeClose();
  await retry.waitFor();
  await button("任务操作：BMS 联调").click();
  await button("自定义操作…").click();
  assert.equal(await description.inputValue(),prompt);
  assert.equal(await modal.getByRole("checkbox", {name:"仅后台操作",exact:true}).isChecked(), false);
  await button("本机解析").click();
  await modal.locator(".preview-step").last().getByText(/已就绪/).waitFor();
  await page.evaluate(()=>window.automationFixture.holdSave=true);
  await button("保存并启用").click();
  await page.waitForFunction(()=>!!window.automationFixture.releaseSave);
  await nativeClose();
  await retry.click();
  assert.equal(await button("保存并启用").isDisabled(),true);
  await page.evaluate(()=>window.automationFixture.releaseSave());
  await modal.getByText("操作已保存").waitFor();

  // Reopening cannot authorize a pending manual launch from the previous view.
  await page.evaluate(()=>window.automationFixture.holdPreflight=true);
  await button("手动执行").click();
  await page.waitForFunction(()=>!!window.automationFixture.resume);
  await nativeClose();
  await retry.click();
  await page.evaluate(()=>window.automationFixture.resume());
  await modal.getByText(/未启动操作/).waitFor();
  const {writes,starts,decisions}=await page.evaluate(()=>window.automationFixture);
  assert.equal(writes.length,1);
  assert.deepEqual([starts,decisions],[[],[]]);
  await button("关闭执行中心").click();
  await modal.waitFor({state:"detached"});
}

const approvalStamp="窗口与控件校验码 0123456789abcdef01234567 0123456789abcdef01234567.v2.012345.123456.234567.345678.456789 0123456789abcdef01234567\n";

async function exerciseBugLinks(page, modal, button, fits) {
  const url="https://devops.aliyun.com/projex/project/test/bug/1";
  await page.evaluate(url=>{
    const active={taskId:"local",url,number:"BMS-218",title:"检查表单校验",status:"处理中",detail:"已同步开始日期"};
    window.automationFixture.links=[active,
      {...active,taskId:"other",url:url+"2",number:"BMS-219",status:"同步失败",detail:"网络异常，请先核对云效中的工时记录"}];
  },url);
  await button("更多设置").click();
  await button("执行中心").click();
  await modal.getByText("处理中",{exact:true}).waitFor();
  await modal.getByText(/网络异常/).waitFor();
  assert.equal(await button("停止联动").count(),1);
  await fits("yunxiao-links");
  await button("停止联动").click();
  const confirm=button("确认停止联动");
  assert.equal(await confirm.isDisabled(),true);
  await confirm.evaluate(node=>node.click());
  assert.equal(await page.evaluate(()=>window.automationFixture.unlinks),undefined);
  await button("取消").click();
  await button("停止联动").click();
  await confirm.click({trial:true});
  await fits("yunxiao-unlink");
  await confirm.evaluate(node=>{node.click();node.click();});
  await modal.getByText("已停止后续联动",{exact:true}).waitFor();
  assert.equal(await modal.getByText("BMS-218",{exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.unlinks),[{taskId:"local",url}]);
  assert.equal(await button("停止联动").count(),0);
  await button("关闭执行中心").click();
}

async function exerciseLoginPrompt(page, modal, button, fits) {
  const notice = page.getByRole("dialog", { name:"云效需要登录", exact:true });
  const data = () => page.evaluate(() => window.automationFixture);
  const input = page.getByRole("textbox", { name:"添加待办", exact:true });
  const open = button("去登录"), resume = button("已登录，继续");
  const reason = "云效登录已过期，请重新登录";
  await input.fill("保留草稿");
  await page.evaluate(reason => {
    const f = window.automationFixture;
    f.rules = [{ id:"work",taskId:"local",enabled:true,trigger:"manual",offsetMinutes:0,
      name:"更新工单",steps:[{kind:"yunxiaoEdit", url:"https://devops.aliyun.com/projex/project/p/req/one",
        via:"chrome",field:"status",text:"处理中",target:"",app:"",confirm:true}] }];
    f.runs = [{id:19, groupId:19, taskId:"local",ruleId:"work",name:"更新工单",status:"failed",stepIndex:0,output:"",
      detail:reason,reason,loginRequired:true,canResume:true,scheduledAt:"2027-01-02 11:21"}];
    window.todoFixture.actionResults=[{seq:10,name:"更新工单",status:"failed",stepIndex:0,loginRequired:true,runId:19}];
    window.dispatchEvent(new Event("focus"));
  },reason);
  await page.locator(".action-result").waitFor();
  assert.equal(await notice.count(), 0);
  assert.equal(await input.inputValue(), "保留草稿");
  await input.fill("");
  await notice.waitFor();
  assert.ok(await input.evaluate(el => el === document.activeElement));
  assert.equal(await modal.count(),0);
  assert.deepEqual((await data()).logins, []);
  await open.click({trial:true});
  await assertReachable(resume);
  assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight));
  if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/login-main-"+page.viewportSize().width+".png"});
  await page.evaluate(()=>window.automationFixture.holdLogin=true);
  await open.evaluate(el=>{el.click();el.click();});
  await page.waitForFunction(()=>!!window.automationFixture.releaseLogin);
  assert.ok(await resume.isDisabled());
  await page.evaluate(()=>{
    window.automationFixture.holdLogin=false;
    window.automationFixture.releaseLogin();
    window.dispatchEvent(new Event("focus"));
  });
  await notice.getByText(/请在 Chrome 完成登录/).waitFor();
  assert.deepEqual((await data()).logins,[{id:19,expectedDetail:reason}]);
  assert.deepEqual((await data()).resumptions,[]);
  await button("稍后处理").click();
  await page.clock.fastForward(6100);
  await notice.waitFor({state:"detached"});
  await button("查看操作结果").click();
  const show=button("处理登录");
  await show.click();
  await resume.click({trial:true});
  await fits("login-center");
  await resume.evaluate(el=>{el.click();el.click();});
  await modal.getByText(/已请求继续云效操作/).waitFor();
  await modal.getByText("待处理",{exact:true}).waitFor();
  assert.deepEqual((await data()).resumptions,[{id:19,expectedDetail:reason,reconcile:false}]);
  // A second failed check produces a new receipt for the same occurrence.
  await page.evaluate(reason=>{
    const f=window.automationFixture;
    Object.assign(f.runs.at(-1), {status:"failed",canResume:true,loginRequired:true,detail:reason,reason});
  },reason);
  await button("刷新执行中心").click();
  await show.waitFor();
  assert.equal(await notice.count(),0);
  // A separate execution in the same minute must still offer a login.
  await page.evaluate(()=>Object.assign(window.automationFixture.runs.at(-1), {id:21,groupId:21,scheduledAt:"2027-01-02 11:21"}));
  await button("刷新执行中心").click();
  await notice.waitFor();
  await page.evaluate(()=>window.automationFixture.runs.at(-1).status="unknown");
  await button("刷新执行中心").click();
  await notice.waitFor({state:"detached"});
  assert.equal(await show.count(),0);
  await button("关闭执行中心").click();
  await page.evaluate(()=>{
    const f=window.automationFixture;
    Object.assign(f.runs.at(-1), {id:22,groupId:22,status:"failed",scheduledAt:"2027-01-02 11:23"});
    window.todoFixture.actionResults=[{seq:11,runId:22,name:"更新工单",status:"failed",stepIndex:0,loginRequired:true}];
    window.dispatchEvent(new Event("focus"));
  });
  await notice.waitFor();
  await resume.click();
  await page.getByText(/已请求继续云效操作/).waitFor();
  await notice.waitFor({state:"detached"});
  await page.evaluate(()=>{
    window.todoFixture.actionResults=[{seq:11,name:"更新工单",status:"failed",stepIndex:0}];
    window.dispatchEvent(new Event("focus"));
  });
  await page.clock.fastForward(3500);
  assert.equal(await page.locator(".action-result").count(),0);
  const state=await data();
  assert.equal(state.resumptions.length,2);
  assert.deepEqual(state.resumptions.at(-1),{id:22,expectedDetail:reason,reconcile:false});
  assert.deepEqual([state.decisions,state.starts,state.writes,state.proposals],[[],[],[],[]]);
}

async function exerciseOutcomeAndResume(page, modal, button, fits) {
  const reason="未找到已打开的标签页，请在 Chrome 中打开目标文档。";
  const detail="BMS 联调 · 第 2/2 步\n表格预览\n"+reason;
  await page.evaluate(({reason,detail})=>{
    const f=window.automationFixture;
    f.plugins.feishu=f.plugins.session=true;
    const rule={id:"report",taskId:"local",name:"填写周报",enabled:true,trigger:"manual",offsetMinutes:0,
      workitemId:"", requireStatus:"", steps:[{kind:"session",confirm:true},{kind:"feishuTable",via:"chrome",confirm:true}]};
    f.rules=[rule,{...rule,id:"prior"},{...rule,id:"web",steps:[{kind:"openUrl",confirm:false,url:"https://example.org"}]}];
    const failed={ruleId:rule.id,taskId:rule.taskId,name:rule.name,scheduledAt:"2026-12-29 09:31",
      status:"failed",stepIndex:1,detail,reason,output:"",canResume:true};
    f.runs=[{...failed,id:10},{...failed,id:9,status:"succeeded",stepIndex:0,detail:"已完成整理",output:"已生成 2 行"},
      {...failed,id:8,ruleId:"prior",status:"unknown",reason:"提交后的回执丢失",canReconcile:true},
      {...failed,id:7,status:"unknown"},{...failed,id:6,canResume:"true"},
      {...failed,id:5,taskId:"other"},{...failed,id:4,stepIndex:5},
      {...failed,id:3,status:"unknown",stepIndex:0,canReconcile:true},
      {...failed,id:2,ruleId:"web",stepIndex:0,status:"unknown",canReconcile:true}];
    f.holdResume=true;
  },{reason,detail});
  await button("更多设置").click();
  await button("执行中心").click();
  const again=button("从第 2 步继续");
  const reconcile=button("核对原表再续填");
  const data=()=>page.evaluate(()=>window.automationFixture);
  const first=modal.getByRole("article").first();
  await first.getByText(/失败原因.*未找到已打开的标签页/).waitFor();
  await modal.getByText("执行成功",{exact:true}).waitFor();
  await modal.getByText("已生成 2 行",{exact:true}).waitFor();
  assert.equal(await again.count(),1);
  assert.equal(await reconcile.count(),1);
  await first.getByText(/第 2 步 .* 共 2 步/).waitFor();
  await again.click({trial:true});
  await fits("resume-failed");
  await first.getByText("查看执行详情").click();
  assert.equal(await first.locator(".output").textContent(),detail);
  await again.click({trial:true});
  await again.evaluate(el=>{el.click();el.click();});
  await page.waitForFunction(()=>!!window.automationFixture.releaseResume);
  assert.ok(await again.isDisabled());
  assert.ok(await reconcile.isDisabled());
  assert.deepEqual((await data()).resumptions,[{id:10,expectedDetail:detail,reconcile:false}]);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.holdResume=false;
    f.releaseResume();
  });
  await first.getByText("待处理",{exact:true}).waitFor();
  await modal.getByRole("article").nth(1).getByText("执行失败",{exact:true}).waitFor();
  await modal.getByText(/重新预检后需再次确认/).waitFor();
  assert.equal(await again.count(),0);
  const notice=modal.getByText(/续填沿用上次行数据/);
  await reconcile.click({trial:true});
  await notice.scrollIntoViewIfNeeded();
  await fits("reconcile-unknown");
  await page.evaluate(()=>window.automationFixture.loseResume=true);
  await reconcile.click();
  await modal.getByText("模拟续做回执丢失").waitFor();
  await reconcile.waitFor({state:"detached"});
  const state=await data();
  assert.deepEqual(state.resumptions.at(-1),{id:8,expectedDetail:detail,reconcile:true});
  assert.equal(state.resumptions.length,2);
  assert.deepEqual([state.decisions,state.starts,state.proposals,state.writes],[[],[],[],[]]);

  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.runs=[{...f.runs[0],id:13,status:"pending",detail:"写入前请核对原表",requiresForeground:true},
      {...f.runs[0],id:12,status:"pending",stepIndex:0,ruleId:"web",name:"打开帮助",detail:"https://example.org"}];
  });
  await button("刷新执行中心").click();
  await button("授权前台写入").click({trial:true});
  await button("确认打开网页").waitFor();
  await modal.getByText(/Chrome 可能切到前台/).waitFor();
  await fits("foreground-authorization");
  assert.deepEqual((await data()).decisions,[]);
  await button("关闭执行中心").click();
}

async function exerciseFlowApproval(page, modal, button, fits) {
  const detail="BMS 联调 · 第 1/3 步\n「Safari」中的「#entry」 · textfield\n"+approvalStamp+"后台定位填写\nTL-080";
  const steps=["第 1 步 · 填写 #entry · TL-080","第 2 步 · 点击 核对验收码（#check）"];
  const offer={token:"a".repeat(32),steps};
  const run={id:1,ruleId:"form",taskId:"local",name:"连续填写",scheduledAt:"2026-12-29 09:31",
    status:"pending",stepIndex:0,detail,output:"",foregroundAvailable:true,backgroundOnlyAvailable:true,flowOffer:offer};
  await page.evaluate(({run,steps})=>{
    const f=window.automationFixture;
    f.acceptDecision=f.holdCheck=true;
    f.rules=[{id:"form",taskId:"local",name:run.name,steps:[...steps,{kind:"appForegroundPress"}]}];
    f.runs=[run,{...run,id:2,flowOffer:{...run.flowOffer,token:"b".repeat(32)}}];
  },{run,steps:safariSteps});
  const card=modal.getByRole("article").first();
  const flow=card.getByRole("button",{name:"确认执行 2 步"});
  const background=card.getByRole("checkbox",{name:"仅后台，不请求聚焦"});
  const foreground=card.getByRole("checkbox",{name:"仅本次前台输入"});
  const decisions=()=>page.evaluate(()=>window.automationFixture.decisions);
  const update=async changes=>{
    await page.evaluate(({run,changes})=>window.automationFixture.runs=[{...run,...changes}],{run,changes});
    await button("刷新执行中心").click();
  };
  await button("更多设置").click();
  await button("执行中心").click();
  await page.waitForFunction(()=>!!window.automationFixture.releaseCheck);
  await assertBlockedAfterGuard(page,flow);
  await page.evaluate(()=>window.automationFixture.releaseCheck());
  await flow.click({trial:true});
  assert.deepEqual(await card.getByRole("listitem").allInnerTexts(),steps);
  assert.equal(await foreground.isChecked(),false);
  assert.equal(await background.count(),0);
  await fits("flow-confirm");
  await clickTwiceAtSamePoint(page,flow,modal.getByText("已确认",{exact:true}));
  const first={id:2,approve:true,expectedDetail:detail,flowToken:"b".repeat(32),backgroundOnly:true};
  assert.deepEqual(await decisions(),[first]);
  await card.getByText(/默认后台填写/).waitFor();
  await foreground.check();
  assert.equal(await background.count(),0);
  assert.equal(await flow.count(),0);
  assert.equal(await button("仅执行此步").count(),0);
  await foreground.uncheck();
  await card.getByText(/默认后台填写/).waitFor();
  assert.equal(await flow.isDisabled(),true);
  assert.equal(await foreground.isChecked(),false);
  await flow.click({trial:true});
  await fits("flow-background");
  await flow.click();
  await modal.getByText("已确认",{exact:true}).nth(1).waitFor();
  assert.deepEqual(await decisions(),[first,
    {id:1,approve:true,expectedDetail:detail,flowToken:offer.token,backgroundOnly:true}]);

  // The id and current detail can survive a change to later steps. Never
  // send a token from the old card, or allow an earlier choice to carry over.
  await update({id:3});
  const old=await flow.elementHandle();
  await page.evaluate(()=>{
    const offer=window.automationFixture.runs[0].flowOffer;
    offer.token="c".repeat(32);
    offer.steps[1]="第 2 步 · 点击 新按钮（#other）";
  });
  await page.clock.fastForward(5500);
  await card.getByText(/新按钮/).waitFor();
  assert.equal(await background.count(),0);
  await old.evaluate(el=>el.click());
  assert.equal((await decisions()).length,2);
  await button("仅执行此步").click();
  assert.deepEqual((await decisions()).at(-1),{id:3,approve:true,expectedDetail:detail,backgroundOnly:true});
  await update({id:4});
  await foreground.check();
  await button("确认前台输入").click();
  assert.deepEqual((await decisions()).at(-1),{id:4,approve:true,expectedDetail:detail,foreground:true});
  await update({id:5});
  await button("跳过").click();
  assert.deepEqual((await decisions()).at(-1),{id:5,approve:false,expectedDetail:detail});

  const invalid=[null,{...offer,token:"a".repeat(31)},{...offer,steps:steps.slice(0,1)},
    {...offer,steps:[steps[0],null]},{...offer,steps:[steps[1],steps[0]]},
    {...offer,steps:[steps[0],steps[1]+"\n伪造"]},{...offer,steps:[steps[0],steps[1]+"字".repeat(256)]},
    {...offer,steps:Array.from({length:9},(_,i)=>"第 "+(i+1)+" 步 · 核对")}];
  await page.evaluate(({run,invalid})=>{
    window.automationFixture.runs=invalid.map((flowOffer,i)=>({...run,id:10+i,flowOffer,backgroundOnlyAvailable:"true"}));
  },{run,invalid});
  await button("刷新执行中心").click();
  await button("确认执行").nth(invalid.length-1).waitFor();
  assert.equal(await modal.getByRole("listitem").count(),0);
  assert.equal(await background.count(),0);
  await button("确认执行").first().click();
  assert.deepEqual((await decisions()).at(-1),{id:9+invalid.length,approve:true,expectedDetail:detail});
  assert.equal((await decisions()).length,6);
  await button("关闭执行中心").click();
}

async function exerciseBackgroundFillAndClick(page, modal, button, fits) {
  const fill="BMS 联调 · 第 1/2 步\n「Safari」中的「#entry」 · textfield\n"+approvalStamp+
    "后台定位填写，仅向原空文本框写入一次。若目标窗口自行前置，仍按原控件写入，不模拟按键，应用可能自动保存\nTL-080";
  const click="BMS 联调 · 第 2/2 步\n「Safari」中的「#check」 · button\n"+approvalStamp+
    "点击控件，可能立即触发应用内操作";
  const fillResult="已核对输入内容，原目标窗口在前台，未模拟按键";
  const clickResult="已发出点击，请核对应用内结果";
  await page.evaluate(({steps,fill})=>{
    const f=window.automationFixture;
    f.acceptDecision=true;
    f.rules=[{id:"form",taskId:"local",name:"TL-080",steps}];
    f.runs=[{id:1,ruleId:"form",taskId:"local",name:"TL-080",scheduledAt:"2026-12-29 09:31",
      status:"pending",stepIndex:0,detail:fill,output:"",foregroundAvailable:true}];
  },{steps:safariSteps,fill});
  await button("更多设置").click();
  await button("执行中心").click();
  const confirm=button("确认执行");
  const cards=modal.getByRole("article");
  await confirm.click({trial:true});
  assert.equal(await cards.locator(".output").textContent(),fill.replace(approvalStamp,""));
  assert.equal(await cards.getByRole("checkbox",{name:"仅本次前台输入"}).isChecked(),false);
  await fits("background-confirm");
  await confirm.click();
  await cards.getByText("已确认",{exact:true}).waitFor();

  // The target app surfaced itself. Returning must neither replay the fill
  // nor implicitly authorize the pending click, even when both are listed.
  await page.evaluate(fillResult=>{
    window.dispatchEvent(new Event("blur"));
    const f=window.automationFixture;
    f.runs.push({...f.runs[0],id:2,stepIndex:1,status:"queued",waitingForFocus:true,detail:"",foregroundAvailable:false});
    Object.assign(f.runs[0],{status:"succeeded",output:fillResult});
  },fillResult);
  await page.clock.fastForward(5500);
  await cards.getByText(fillResult,{exact:true}).waitFor();
  await cards.getByText("请切回待办清单核对下一步").waitFor();
  assert.equal(await confirm.count(),0);
  await fits("background-return");
  await page.evaluate(click=>{
    Object.assign(window.automationFixture.runs[1],{status:"pending",waitingForFocus:false,detail:click});
    window.dispatchEvent(new Event("focus"));
  },click);
  await confirm.click({trial:true});
  assert.equal(await cards.getByRole("checkbox").count(),0);
  assert.equal(await cards.first().locator(".output").textContent(),click.replace(approvalStamp,""));
  const approvedFill={id:1,approve:true,expectedDetail:fill};
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[approvedFill]);
  await fits("background-confirm-click");
  await confirm.click();
  await cards.getByText("已确认",{exact:true}).waitFor();
  await page.evaluate(output=>Object.assign(window.automationFixture.runs[1],{status:"succeeded",output}),clickResult);
  await page.clock.fastForward(5500);
  await cards.getByText(clickResult,{exact:true}).waitFor();
  assert.equal(await cards.getByText("执行成功",{exact:true}).count(),2);
  assert.deepEqual(await cards.locator(".output").allTextContents(),[
    click.replace(approvalStamp,""),clickResult,fill.replace(approvalStamp,""),fillResult,
  ]);
  const {rechecks,decisions}=await page.evaluate(()=>window.automationFixture);
  assert.deepEqual(rechecks,[{id:1,expectedDetail:fill},{id:2,expectedDetail:click}]);
  assert.deepEqual(decisions,[approvedFill,{id:2,approve:true,expectedDetail:click}]);
  await fits("background-history");
  await cards.getByText(fillResult,{exact:true}).scrollIntoViewIfNeeded();
  await fits("background-history-fill");
  await button("关闭执行中心").click();
}

async function exerciseApprovalHistory(page, modal, button, fits) {
  const target="BMS 联调 · 第 1/1 步\n「网页应用」中的「#entry」 · textfield\n";
  const content="后台定位填写，先在应用内聚焦，再向空文本框写入一次。应用可能切换窗口或自动保存\nTL-080";
  const detail=target+approvalStamp+content;
  await page.evaluate(detail=>{
    const f=window.automationFixture;
    f.acceptDecision=true;
    f.rules=[{id:"fill",taskId:"local",name:"填写验收",steps:[{kind:"appFill",target:"#entry"}]}];
    f.runs=[{id:1,ruleId:"fill",taskId:"local",name:"填写验收",scheduledAt:"2026-12-29 01:49",
      status:"pending",stepIndex:0,detail,output:""}];
  },detail);
  await button("更多设置").click();
  await button("执行中心").click();
  const card=modal.getByRole("article");
  await button("确认执行").click();
  await card.getByText("已确认",{exact:true}).waitFor();
  const failure="前台窗口已变化，未发送正文（FRONT_WINDOW_CHANGED）";
  await page.evaluate(reason=>{
    const run=window.automationFixture.runs[0];
    run.status="failed";
    run.detail+="\n"+reason;
  },failure);
  await page.clock.fastForward(5500);
  await card.getByText("执行失败",{exact:true}).waitFor();
  assert.equal(await modal.getByText(/等待执行结果/).count(),0);
  assert.equal(await card.locator(".output").textContent(),target+content+"\n"+failure);
  await fits("history-failed");
  const forged=detail+"\n"+approvalStamp+"原文";
  await page.evaluate(detail=>{
    const f=window.automationFixture;
    f.runs=[{...f.runs[0],id:2,status:"succeeded",detail,output:"已核对输入内容"}];
  },forged);
  await button("刷新执行中心").click();
  await card.getByText("执行成功",{exact:true}).waitFor();
  assert.equal(await card.locator(".output").first().textContent(),target+content+"\n"+approvalStamp+"原文");
  const {rechecks,decisions}=await page.evaluate(()=>window.automationFixture);
  assert.deepEqual(rechecks,[{id:1,expectedDetail:detail}]);
  assert.deepEqual(decisions,[{id:1,approve:true,expectedDetail:detail}]);
  const digest="0123456789abcdef01234567";
  const windowStamp="窗口校验码 "+digest+"\n";
  const notificationStamp="通知校验码 "+digest+"\n";
  const cases=[
    ["appClear","#entry","「记录」中的「#entry」 · textfield",approvalStamp+"将清空 3 个字符 · "+digest+"\n","将清空 3 个字符\n"],
    ["appScreenshot","","「记录」当前窗口",approvalStamp,""],
    ["appResizeWindow","","「记录」 · 已定位唯一窗口",windowStamp,""],
    ["appDismissAll","","「记录」通知 · 全部 2 条",notificationStamp,""],
    ["appNotificationAction","任务","「记录」通知 · 「任务」",notificationStamp,""],
    ["appDismiss","任务","「记录」通知 · 「其他」",notificationStamp,notificationStamp],
    ["appMoveWindow","","「其他」 · 已定位唯一窗口",windowStamp,windowStamp],
  ];
  const prefix="BMS 联调 · 第 1/1 步\n";
  const body="正文\n"+windowStamp+notificationStamp+"原文";
  await page.evaluate(({cases,prefix,body})=>{
    const f=window.automationFixture;
    f.rules=cases.map(([kind,target])=>({id:kind,taskId:"local",name:kind,steps:[{kind,app:"记录",target}]}));
    f.runs=cases.map(([kind,,header,stamp],i)=>({...f.runs[0],id:i+3,ruleId:kind,name:kind,
      detail:prefix+header+"\n"+stamp+body,output:""}));
  },{cases,prefix,body});
  await button("刷新执行中心").click();
  for (const [kind,,header,,expected] of cases) {
    const row=card.filter({has:page.getByText(kind,{exact:true})}).locator(".output");
    assert.equal(await row.textContent(),prefix+header+"\n"+expected+body);
  }
  await button("关闭执行中心").click();
}

async function exerciseApprovalRecheck(page, modal, button, fits) {
  const target="BMS 联调 · 第 1/3 步\n「浏览器」中的「#entry」 · textfield\n";
  const content="默认后台插入，仅向空文本框写入，应用可能自动保存\nTL-080";
  const detail=target+approvalStamp+content;
  const error="重新核对时发现文档外的选中项已变化，请核对标签页和接收人（OUTER_CONTEXT_CHANGED）";
  await page.evaluate(({detail,error})=>{
    const f=window.automationFixture;
    const rule={id:"input",taskId:"local",name:"TL-080-AI-111",enabled:true,trigger:"manual",
      steps:[{kind:"appFill",target:"#entry"},{kind:"draft"},{kind:"appClick",target:"#check"}]};
    const run={id:9,ruleId:rule.id,taskId:"local",name:rule.name,scheduledAt:"2026-12-28 23:18",
      status:"pending",stepIndex:0,detail,output:"",foregroundAvailable:true};
    f.rules=[rule,{...rule,id:"linked",workitemId:"item1"},{...rule,id:"mixed",steps:[{kind:"appFill"},{kind:"webhook"}]}];
    f.runs=[run,...[{ruleId:"linked"},{ruleId:"mixed"},{ruleId:"deleted"},{status:"unknown"},
      {status:"approved"},{stepIndex:1},{taskId:"other"}].map((fields,i)=>({...run,...fields,id:i+1,name:"其他记录 "+i}))];
    f.holdCheck=true;
    f.checkError=error;
  },{detail,error});
  const open=async()=>{
    await button("更多设置").click();
    await button("执行中心").click();
    await modal.getByText("TL-080-AI-111",{exact:true}).waitFor();
  };
  const card=modal.getByRole("article").filter({hasText:"TL-080-AI-111"});
  const confirm=card.getByRole("button",{name:"确认执行"});
  const skip=card.getByRole("button",{name:"跳过"});
  const choice=card.getByRole("checkbox");
  const check=card.getByText(/正在核对当前窗口/);
  const alert=card.getByRole("alert");
  const assertOnlyReads=async count=>{
    const {starts,decisions,writes,rechecks}=await page.evaluate(()=>window.automationFixture);
    assert.deepEqual([starts,decisions,writes],[[],[],[]]);
    assert.deepEqual(rechecks,Array(count).fill({id:9,expectedDetail:detail}));
  };
  await open();
  await check.waitFor();
  assert.equal(await card.locator(".output").textContent(),target+content);
  await assertBlockedAfterGuard(page,confirm);
  assert.equal(await choice.isDisabled(),true);
  await assertOnlyReads(1);

  // Reopening serializes a fresh read. The old reply cannot enable or
  // disable the current card, even when the id and text match exactly.
  await button("关闭执行中心").click();
  await page.evaluate(()=>window.automationFixture.checkError="");
  await open();
  await check.waitFor();
  await assertOnlyReads(1);
  await page.evaluate(()=>window.automationFixture.releaseCheck());
  await confirm.click({trial:true});
  assert.equal(await alert.count(),0);
  await assertOnlyReads(2);
  await choice.check();
  await card.getByRole("button",{name:"确认前台输入"}).click({trial:true});
  await page.evaluate(error=>{
    window.automationFixture.checkError=error;
    window.automationFixture.holdCheck=true;
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  },error);
  await page.waitForFunction(()=>window.automationFixture.rechecks.length===3);
  await card.getByRole("button",{name:"确认前台输入"}).evaluate(el=>el.click());
  await card.getByText("正在核对本次确认…").waitFor();
  await assertOnlyReads(3);
  await page.evaluate(()=>window.automationFixture.releaseCheck());
  await alert.waitFor();
  assert.match(await alert.innerText(),/OUTER_CONTEXT_CHANGED.*恢复原窗口/);
  assert.equal(await choice.isChecked(),false);
  await skip.click({trial:true});
  assert.equal(await confirm.isDisabled(),true);
  await confirm.evaluate(el=>el.click());
  await alert.scrollIntoViewIfNeeded();
  await fits("recheck-changed");

  const listReads=await page.evaluate(()=>window.automationFixture.listReads);
  await page.clock.fastForward(11000);
  await page.waitForFunction(before=>window.automationFixture.listReads>before,listReads);
  await assertOnlyReads(3);
  assert.equal(await confirm.isDisabled(),true);

  await page.evaluate(()=>window.automationFixture.checkError="");
  await button("刷新执行中心").click();
  await confirm.click({trial:true});
  await assertOnlyReads(4);
  await fits("recheck-restored");
  // Never hide stamp-shaped payload lines. A mismatched target or title
  // invalidates even the apparent metadata line, leaving the full text intact.
  const forged=detail+"\n"+approvalStamp+"正文仍可见";
  for (const [raw,visible] of [
    [forged,target+content+"\n"+approvalStamp+"正文仍可见"],
    [detail.replace("#entry","#other")], [detail.replace("BMS","Other")],
    [detail.replace(".v2.",".v6.")],
  ]) {
    await page.evaluate(raw=>window.automationFixture.runs[0].detail=raw,raw);
    await button("刷新执行中心").click();
    await page.waitForFunction(raw=>window.automationFixture.rechecks.at(-1)?.expectedDetail===raw,raw);
    await confirm.click({trial:true});
    assert.equal(await card.locator(".output").textContent(),visible ?? raw);
  }
  await button("操作").click();
  await page.evaluate(forged=>{
    const f=window.automationFixture;
    f.checkError="重新核对时发现旧版待确认记录已失效，请跳过后重新发起（APPROVAL_EXPIRED）";
    f.runs[0].detail=forged;
  },forged);
  await button("执行记录").click();
  await alert.waitFor();
  assert.match(await alert.innerText(),/跳过后重新发起/);
  assert.doesNotMatch(await alert.innerText(),/恢复原窗口/);
  assert.equal(await confirm.isDisabled(),true);
  await skip.click();
  await card.getByText("已跳过",{exact:true}).waitFor();
  const {starts,decisions,rechecks}=await page.evaluate(()=>window.automationFixture);
  assert.equal(rechecks.length,9);
  assert.equal(rechecks.at(-1).expectedDetail,forged);
  assert.deepEqual(starts,[]);
  assert.deepEqual(decisions,[{id:9,approve:false,expectedDetail:forged}]);
  await button("关闭执行中心").click();

  // A new card can lose only its optional keyboard path. The original
  // offer in SQLite must not revive the choice when the list is polled.
  await page.evaluate(detail=>{
    const f=window.automationFixture;
    f.runs=[{...f.runs[0],id:10,status:"pending",detail,output:""}];
    f.checkError="";
  },detail);
  await open();
  for (const restore of [true,false]) {
    await choice.check();
    await page.evaluate(()=>window.automationFixture.canFocus=false);
    await button("刷新执行中心").click();
    await choice.waitFor({state:"detached"});
    await confirm.click({trial:true});
    assert.equal(await alert.count(),0);
    if (restore) {
      const before=await page.evaluate(()=>window.automationFixture.listReads);
      await page.evaluate(()=>window.automationFixture.canFocus=true);
      await page.clock.fastForward(11000);
      await page.waitForFunction(n=>window.automationFixture.listReads>n,before);
      assert.equal(await choice.count(),0);
      assert.equal(await page.evaluate(()=>window.automationFixture.rechecks.length),11);
      await page.evaluate(()=>window.automationFixture.malformedCheck=true);
      await button("刷新执行中心").click();
      await card.getByText(/窗口核对结果不完整/).waitFor();
      assert.equal(await confirm.isDisabled(),true);
      await page.evaluate(()=>window.automationFixture.malformedCheck=false);
      await button("刷新执行中心").click();
      await choice.waitFor();
      assert.equal(await choice.isChecked(),false);
    }
  }
  await fits("recheck-background-only");
  assert.equal(await page.evaluate(()=>window.automationFixture.decisions.length),1);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.holdCheck=true;
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForFunction(()=>!window.automationFixture.holdCheck);
  await confirm.evaluate(el=>{el.click();el.click();});
  await card.getByText("正在核对本次确认…").waitFor();
  assert.equal(await page.evaluate(()=>window.automationFixture.decisions.length),1);
  await page.evaluate(()=>window.automationFixture.releaseCheck());
  await card.getByText("执行成功",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.automationFixture.decisions.length),2);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions.at(-1)),
    {id:10,approve:true,expectedDetail:detail});
  await button("关闭执行中心").click();

  const focused="后台定位填写，先在应用内聚焦，再向空文本框写入一次。应用可能切换窗口或自动保存\nTL-080";
  const expectedDetail=target+approvalStamp+focused;
  await page.evaluate(detail=>{
    const f=window.automationFixture;
    f.runs=[{...f.runs[0],id:11,status:"pending",detail,output:""}];
    f.canFocus=true;
  },expectedDetail);
  await open();
  await confirm.click({trial:true});
  assert.equal(await card.locator(".output").textContent(),target+focused);
  assert.equal(await choice.isChecked(),false);
  await fits("background-focused-value");
  await confirm.click();
  await card.getByText("执行成功",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions.at(-1)),
    {id:11,approve:true,expectedDetail});
  await button("关闭执行中心").click();
}

async function exerciseForegroundChoice(page, modal, button, fits) {
  const target="「编辑器」中的「#entry」 · textfield\n"+approvalStamp;
  const detail=target+"默认后台插入，仅向空文本框写入，应用可能自动保存\nTL-080";
  const replacement=target+"默认后台替换，应用可能自动保存\nTL-080";
  await page.evaluate(({detail,replacement})=>{
    const run={ruleId:"input",taskId:"local",scheduledAt:"2026-12-28 13:22",status:"pending",
      stepIndex:0,detail,output:"",permissionDenied:false};
    window.automationFixture.runs=[
      {foregroundAvailable:true},{foregroundAvailable:true},{foregroundAvailable:true},
      {foregroundAvailable:false,detail:replacement},{},{foregroundAvailable:"true"},
      {foregroundAvailable:true,status:"unknown"},{foregroundAvailable:true,status:"running"}
    ].map((fields,i)=>({...run,...fields,id:8-i,name:"记录 "+(8-i)}));
  },{detail,replacement});
  const choice=modal.getByRole("checkbox",{name:"仅本次前台输入",exact:true});
  const confirm=button("确认前台输入");
  const decisions=()=>page.evaluate(()=>window.automationFixture.decisions);
  const open=async ()=>{
    await button("更多设置").click();
    await button("执行中心").click();
    await choice.first().waitFor();
    assert.equal(await choice.count(),3);
    assert.equal(await choice.first().isChecked(),false);
    assert.equal(await confirm.count(),0);
  };
  const refresh=async (name,changes={})=>{
    await page.evaluate(({name,changes})=>{
      Object.assign(window.automationFixture.runs[0],{name},changes);
    },{name,changes});
    await button("刷新执行中心").click();
    await modal.getByText(name,{exact:true}).waitFor();
  };
  await open();
  const first=modal.locator("article").first();
  assert.equal(await first.locator(".output").textContent(),detail);
  assert.deepEqual(await first.locator("footer button").allInnerTexts(),["跳过","确认执行"]);
  await fits("background-insert");
  await choice.first().check();
  assert.equal(await confirm.isDisabled(),true);
  await first.getByText(/本次改用前台输入/).waitFor();
  await refresh("同一条");
  assert.equal(await choice.first().isChecked(),true);
  await choice.nth(1).check();
  assert.equal(await choice.first().isChecked(),false);
  assert.equal(await confirm.count(),1);
  await button("操作").click();
  await button("执行记录").click();
  assert.equal(await confirm.count(),0);
  await choice.first().check();
  await button("关闭执行中心").click();
  await open();

  // Restoring old content or eligibility must never restore old consent.
  for (const [change,restore] of [
    [{detail:replacement},{detail}], [{id:9},{id:8}], [{foregroundAvailable:false},{foregroundAvailable:true}]
  ]) {
    await choice.first().check();
    await refresh("已变化",change);
    assert.equal(await confirm.count(),0);
    await refresh("已还原",restore);
    assert.equal(await choice.first().isChecked(),false);
  }
  assert.deepEqual(await decisions(),[]);
  await choice.first().check();
  await confirm.click({trial:true});
  await fits("foreground");
  await page.evaluate(()=>window.automationFixture.rejectDecision=true);
  await confirm.click();
  await modal.getByText("待确认内容已变化").waitFor();
  assert.equal(await choice.first().isChecked(),false);
  await choice.first().check();
  await clickTwiceAtSamePoint(page,confirm,modal.getByText("执行成功",{exact:true}));
  const request={id:8,approve:true,foreground:true,expectedDetail:detail};
  assert.deepEqual(await decisions(),[request,request]);
  assert.equal(await choice.first().isChecked(),false);
  await clickTwiceAtSamePoint(page,button("确认执行").first(),modal.getByText("执行成功",{exact:true}).nth(1));
  assert.deepEqual(await decisions(),[request,request,{id:7,approve:true,expectedDetail:detail}]);
  await choice.first().check();
  await button("跳过").first().click();
  await modal.getByText("已跳过",{exact:true}).waitFor();
  assert.deepEqual(await decisions(),[request,request,{id:7,approve:true,expectedDetail:detail},{id:6,approve:false,expectedDetail:detail}]);
  assert.equal(await first.locator(".output").textContent(),replacement);
  assert.equal(await first.getByRole("checkbox").count(),0);
  await button("关闭执行中心").click();
}

async function exerciseForegroundReturn(page, modal, button, fits) {
  await page.evaluate(()=>{
    const run={ruleId:"input",taskId:"local",name:"TL-080-AI-111",scheduledAt:"2026-12-28 14:44",
      output:"",permissionDenied:false};
    window.automationFixture.runs=[
      {...run,id:2,status:"queued",stepIndex:1,detail:"",waitingForFocus:true},
      {...run,id:1,status:"succeeded",stepIndex:0,detail:"本次已确认前台输入"}
    ];
  });
  await button("更多设置").click();
  await button("执行中心").click();
  const card=modal.locator("article").filter({hasText:"第 2 步"});
  const confirm=button("确认执行");
  await card.waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await card.getByText("请切回待办清单核对下一步").waitFor();
  assert.equal(await card.getByRole("button").count(),0);
  await fits("return-waiting");
  // Freeze before the reply. On a busy runner the 600 ms guard can expire
  // between checking the disabled button and simulating the activating click.
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+2000));

  // Activation requests only a fresh listing. Hold the reply so neither
  // the menu guard nor the activating click can approve the next step.
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.holdList=true;
    window.dispatchEvent(new Event("focus"));
    if (!f.releaseList) throw Error("未在回到待办时刷新执行记录");
  });
  await card.getByText("正在核对下一步…").waitFor();
  assert.equal(await confirm.count(),0);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    Object.assign(f.runs[0],{status:"pending",waitingForFocus:false,detail:"点击 #check"});
    f.releaseList();
  });
  await card.getByText("点击 #check").waitFor();
  assert.equal(await confirm.isDisabled(),true);
  await confirm.evaluate(el=>el.click());
  await page.clock.runFor(700);
  assert.equal(await confirm.isEnabled(),true);
  await page.clock.resume();
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  assert.equal(await confirm.isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[]);
  await confirm.click();
  await modal.getByText("模拟回执丢失").waitFor();
  await button("操作").click();
  await page.evaluate(()=>{
    const f=window.automationFixture;
    const before=f.listReads;
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    if (f.listReads!==before) throw Error("不应在操作标签重载执行记录");
  });
  const {decisions,starts,writes}=await page.evaluate(()=>window.automationFixture);
  assert.deepEqual(decisions,[{id:2,approve:true,expectedDetail:"点击 #check"}]);
  assert.deepEqual([starts,writes],[[],[]]);
  await button("关闭执行中心").click();
}

async function exercisePasteWorklog(page, modal, button, fits) {
  // The platform gate is evaluated when the browser preference module loads.
  await page.addInitScript(()=>Object.defineProperty(navigator,"platform",{value:"MacIntel"}));
  await page.reload();
  await button("更多设置").click();
  await button("执行中心").click();
  await button("连接").click();
  const toggle=modal.getByRole("checkbox",{name:"粘贴联动时登记工时",exact:true});
  const ready=async enabled=>{
    await toggle.and(modal.locator("input:enabled")).waitFor();
    assert.equal(await toggle.isChecked(),enabled);
  };
  const retry=button("重新读取工时设置");
  const failed=modal.getByText(/无法确认粘贴工时设置是否已保存/);
  await ready(false);
  await modal.getByText(/只影响之后在主窗口或快速录入粘贴的云效链接。请保留原标签页/).waitFor();
  await modal.getByText(/首次完成，包含夜间，按分钟向上取整。预览时若无法核实工时合计，只同步日期和状态/).waitFor();
  await page.evaluate(()=>window.automationFixture.holdWorklog=true);
  await toggle.click();
  await modal.getByText("正在保存粘贴工时设置…").waitFor();
  assert.equal(await toggle.isDisabled(),true);
  assert.equal(await toggle.isChecked(),false);
  await page.evaluate(()=>window.automationFixture.releaseWorklog());
  await ready(true);
  assert.equal(await page.evaluate(()=>window.automationFixture.profileReads??0),0);
  await fits("paste-worklog");

  await button("操作").click();
  await button("连接").click();
  await ready(true);
  await button("配置 API 和 Webhook").click();
  const webhook=modal.getByLabel("通用 Webhook 地址",{exact:true});
  await webhook.fill("https://example.org/draft");
  await toggle.click();
  await ready(false);
  await page.evaluate(()=>window.automationFixture.worklog.revision++);
  await toggle.click();
  await failed.waitFor();
  assert.equal(await toggle.isDisabled(),true);
  assert.equal(await toggle.isChecked(),false);
  await fits("paste-worklog-conflict");

  await page.evaluate(()=>window.automationFixture.worklog={enabled:true,revision:2**32});
  await retry.click();
  await modal.getByText("无法读取粘贴工时设置。").waitFor();
  assert.equal(await toggle.isDisabled(),true);
  await page.evaluate(()=>{
    const f=window.automationFixture;
    f.worklog={enabled:false,revision:3};
    f.worklogReceipt={enabled:true,revision:3}; // Persisted, but the receipt is stale.
  });
  await retry.click();
  await ready(false);
  await toggle.click();
  await failed.waitFor();
  assert.equal(await toggle.isChecked(),false);
  await retry.click();
  await ready(true);
  assert.equal(await webhook.inputValue(),"https://example.org/draft");
  assert.equal(await button("保存连接").isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.saves),[]);
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.worklogWrites),[
    {enabled:true,expectedRevision:0},{enabled:false,expectedRevision:1},
    {enabled:true,expectedRevision:2},{enabled:true,expectedRevision:3},
  ]);
}

async function exercise(width, height, material, colorScheme) {
  const page = await browser.newPage({viewport:{width,height},colorScheme,timezoneId:"Asia/Shanghai"});
  const errors = [];
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(45000);
  page.on("pageerror",error=>errors.push(error.message));
  // Keep timestamps advancing so Vue can distinguish a later pointer event
  // from one dispatched before a nested capture listener was attached.
  await page.clock.install({time:new Date("2026-12-27T06:40:00Z")});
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
    if (material === "liquidGlass") {
      assert.ok(await modal.evaluate(el => el.getBoundingClientRect().top >= 32), name + " 应避开 macOS 标题栏");
    }
    if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/"+name+"-"+width+".png"});
  };
  try {
    await page.goto(server.resolvedUrls.local[0]);
    await exerciseAutomationHistory(page,modal,button,fits);
    await page.reload();
    await exerciseActionResults(page,modal,button,fits);
    await page.reload();
    await exerciseLoginPrompt(page,modal,button,fits);
    await page.reload();
    await exerciseFeishuEdit(page,modal,button,pick,fits);
    await page.reload();
    await exerciseAutomationImages(page,modal,button,fits);
    await page.reload();
    await exerciseDirectDraft(page,modal,button,fits);
    await page.reload();
    await exerciseYunxiaoEdit(page,modal,button,addStep,fits);
    await page.reload();
    await exerciseBuiltins(page,modal,button,fits);
    await page.reload();
    await exerciseAiSetup(page,modal,button);
    await page.reload();
    await exercisePlugins(page,modal,button,fits);
    await page.reload();
    await exerciseFeishuDocument(page,modal,button,fits);
    await page.reload();
    await exerciseFixedCells(page,modal,button,fits);
    await page.reload();
    await exerciseChromeWeekly(page,modal,button,pick,fits);
    await page.reload();
    await exerciseWeeklyPreview(page,modal,button,fits);
    await page.reload();
    await exerciseTemplateTransfer(page,modal,button,fits);
    await page.reload();
    await exerciseMaterialFallback(page,modal,button,fits);
    await page.reload();
    await exerciseSessions(page,modal,button,pick,fits);
    await page.reload();
    await exerciseActionPicker(page,modal,button,pick,addStep,fits);
    await page.reload();
    await exerciseWorkflow(page,modal,button,pick,fits);
    await page.reload();
    await exerciseControlStates(page,modal,button,addStep,fits);
    await page.reload();
    await exerciseCenterRecovery(page,modal,button,fits);
    await page.reload();
    if (width === 320) {
      await exerciseNaturalTemplate(page,modal,button,fits);
      await page.reload();
      await exerciseParkedDraft(page,modal,button,fits);
      await page.reload();
    }
    await exerciseBugLinks(page,modal,button,fits);
    await page.reload();
    await exerciseOutcomeAndResume(page,modal,button,fits);
    await page.reload();
    await exerciseFlowApproval(page,modal,button,fits);
    await page.reload();
    await exerciseBackgroundFillAndClick(page,modal,button,fits);
    await page.reload();
    await exerciseApprovalHistory(page,modal,button,fits);
    await page.reload();
    await exerciseApprovalRecheck(page,modal,button,fits);
    await page.reload();
    await exerciseForegroundChoice(page,modal,button,fits);
    await page.reload();
    await exerciseForegroundReturn(page,modal,button,fits);
    await page.reload();
    await exerciseTargetSuggestions(page,modal,button,fits);
    await page.reload();
    await exerciseAiPreflight(page,modal,button,fits);
    await page.reload();
    await exerciseMixedDraft(page,modal,button,fits);
    await page.reload();
    await button("任务操作：BMS 联调").click();
    await button("自定义操作…").click();
    await modal.getByLabel("描述自动化需求").waitFor();
    assert.ok(await modal.getByLabel("描述自动化需求").evaluate(el=>document.activeElement===el));
    await fits("composer");
    assert.equal(await button("本机解析").isDisabled(),true);
    await allowForeground(modal);
    await button("手动编排").click();
    await modal.getByLabel("操作名称").waitFor();
    await fits("editor");
    await button("跳至步骤（1）").click();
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
    await allowForeground(modal);
    await button("预览操作").click();
    await button("保存模板").click();
    await button("套用").click();
    await allowForeground(modal);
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
    assert.deepEqual(await page.evaluate(()=>window.automationFixture.decisions),[{id:1,approve:true,expectedDetail:"生成个人微信草稿，需自行发送 · BMS 联调"}]);
    await button("关闭执行中心").click();
    await button("查看待确认操作").waitFor({state:"detached"});
    await button("更多设置").click();
    await button("执行中心").click();
    await button("连接").click();
    if (await page.evaluate(()=>navigator.platform.startsWith("Mac"))) await button("配置 API 和 Webhook").click();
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
    await allowForeground(modal);
    await bindTask(modal);
    const intent=modal.getByLabel("描述自动化需求");
    await intent.fill("提前45分钟准备催办消息");
    await button("本机解析").click();
    await modal.getByText(/有步骤没看懂/).waitFor();
    assert.equal(await page.evaluate(()=>window.automationFixture.proposals.length),0);
    await page.evaluate(()=>{
      window.todoFixture.credential=true;
      Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"example"});
    });
    await button("AI 生成").click();
    assert.equal(await intent.inputValue(),"提前45分钟准备催办消息");
    await button("确认发送并起草").click();
    await modal.locator(".preview-step").waitFor();
    await modal.getByText("提醒测试",{exact:true}).waitFor();
    await modal.getByText(/截止前 45 分钟/).waitFor();
    assert.equal(await button("预览操作").count(),0);
    await button("返回修改").click();
    assert.equal(await modal.getByLabel("操作名称").inputValue(),"提醒测试");
    assert.equal(await modal.getByLabel("相差分钟").inputValue(),"45");
    assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),4);
    const proposed = await page.evaluate(() => window.automationFixture.proposals[0]);
    assert.deepEqual(Object.keys(proposed).sort(), ["approved","backgroundOnly","config","prompt","requestId"]);
    assert.equal(proposed.backgroundOnly, false);
    await pick("第 1 步操作","打开网页");
    await modal.getByLabel("网页地址").fill("https://example.org");
    await addStep(2,"Chrome 预填表单");
    await modal.getByLabel("网页地址").last().fill("https://example.org");
    await modal.getByLabel("表单字段").fill("weeklyReport");
    await addStep(3,"AI 生成内容");
    await page.evaluate(()=>{
      window.todoFixture.aiConfig.enabled=false;
      window.dispatchEvent(new Event("smart-prefs-changed"));
    });
    await modal.getByText(/应用设置 → AI 助手/).waitFor();
    await page.evaluate(()=>{
      window.todoFixture.aiConfig.enabled=true;
      window.dispatchEvent(new Event("smart-prefs-changed"));
    });
    await modal.getByText(/应用设置 → AI 助手/).waitFor({state:"detached"});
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
    await assertBlockedAfterGuard(page,button("保存并启用"));
    await button("返回修改").click();
    await button("移除第 6 步").click();
    await button("预览操作").click();
    await modal.getByText(/会向外部服务发送数据/).waitFor();
    await modal.locator("footer button.primary:enabled").waitFor();
    assert.equal(await button("保存并启用").isEnabled(),true);
    await fits("outgoing");
    await page.keyboard.press("Escape");
    await button("放弃修改").click();

    await page.evaluate(()=>window.todoFixture.credential=false);
    await button("添加操作").click();
    await allowForeground(modal);
    await bindTask(modal);
    // A valid local command can still lack the required task schedule.
    const followUp="跟进时打开 https://example.org/later";
    await intent.fill(followUp);
    await button("本机解析").click();
    await modal.getByText(/请先设置跟进时间/).waitFor();
    await modal.getByText("https://example.org/later",{exact:true}).waitFor();
    await assertBlockedAfterGuard(page,button("保存并启用"));
    await button("返回修改").click();
    await button("重新描述").click();
    assert.equal(await intent.inputValue(),followUp);
    const links="https://example.org/one\nhttps://example.org/two";
    await intent.fill(links);
    await button("本机解析").click();
    await modal.getByText("截止时 · 2026-12-29 00:15").waitFor();
    await modal.getByText("https://example.org/two",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.automationFixture.writes.length),4);
    await button("返回修改").click();
    await button("重新描述").click();
    assert.equal(await intent.inputValue(),links);
    await intent.fill("");
    await modal.getByText("更多示例与模板").click();
    await button("操作应用").click();
    await fits("desktop-intent");
    assert.equal(await page.evaluate(()=>window.automationFixture.permissionReads),0);
    await button("本机解析").click();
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
    await exercisePreviewPreflight(page,modal,button,fits);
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
    await third.getByRole("button",{name:/备忘录/}).click();
    assert.equal(await third.getByLabel("应用名称").inputValue(),"org.test.notes");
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
    await button("#entry").click();
    assert.equal(await third.getByLabel("控件名称").inputValue(),"#entry");
    await third.getByRole("button",{name:"选控件"}).click();
    await button("日程").click();
    assert.equal(await third.getByLabel("控件名称").inputValue(),"日程");
    assert.equal(await third.getByRole("checkbox").count(),0);
    await button("预览操作").click();
    await modal.getByText("日历 · 日程").waitFor();
    await button("保存并启用").click();
    await modal.getByText("操作已保存").waitFor();
    const result=await page.evaluate(()=>{ const {proposals,parses,targetReads,writes}=window.automationFixture; return {proposals,parses,targetReads,writes}; });
    assert.equal(result.proposals.length,1);
    assert.equal(result.parses.length,4);
    assert.deepEqual(result.parses.slice(1,3),[followUp,links].map(prompt => ({prompt,backgroundOnly:false})));
    assert.deepEqual(result.targetReads.at(-1),{app:"日历",kind:"appCheck"});
    assert.equal(result.writes.length,5);
    assert.equal(result.writes.at(-1).expectedRevision,null);
    assert.deepEqual(result.writes.at(-1).rule.steps.map(step=>[step.kind,step.app,step.target,step.confirm]),[
      ["appFill","备忘录","正文",true],["appClick","备忘录","保存",true],["appCheck","日历","日程",true],
    ]);
    await exerciseCandidateSelection(page,modal,button,fits);
    await exerciseManualPreflight(page,modal,fits);
    await exerciseDeferredPreflight(page,modal,button,fits);
    await button("关闭执行中心").click();
    await exercisePermissionRecovery(page,modal,button,fits);
    await exercisePasteWorklog(page,modal,button,fits);
    assert.deepEqual(errors,[]);
    console.log("PASS: local and AI drafts, desktop permissions, preflight, controls, templates, credentials, approval and lost reply",width,height);
  } catch (error) {
    console.error(errors,await modal.allInnerTexts());
    throw error;
  } finally { await page.close(); }
}
try {
  await server.listen();
  await checkPortableTemplates(server);
  browser = await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE ? {executablePath:process.env.BROWSER_EXECUTABLE} : {})});
  await exercise(360,460,"liquidGlass","light");
  await exercise(320,340,"mica","dark");
} finally {
  await browser?.close();
  await server.close();
}
