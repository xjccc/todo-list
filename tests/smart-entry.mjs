import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";
import { checkChecklistIme } from "./checklist-ime.mjs";
import { localEntry, quickTimes } from "../src/entryRules.ts";
import { reminderHint, sceneIcon } from "../src/intent.ts";

const saturday=new Date(2026,11,26,9,30);
assert.equal(localEntry("每周一九点开会",saturday).dueDate,"2026-12-28");
assert.equal(localEntry("每个工作日早上八点签到",saturday).dueDate,"2026-12-28");
assert.equal(localEntry("每个月最后一天上午九点交报表，提前一天提醒",saturday).schedule.remindBefore,1440);
assert.equal(localEntry("每月31日上午九点交报表",new Date(2028,1,27)).dueDate,"2028-02-29");
assert.equal(localEntry("等小王回合同，周四下午两点还没回就催一下",saturday).schedule.waitingUntil,"2026-12-31 14:00");
assert.equal(sceneIcon(localEntry("下周三下午三点提醒我给王老师打个电话",saturday).title),"phone");
assert.equal(quickTimes("2026-12-31","23:56").options[0].dueDate,"2027-01-01");
assert.equal(quickTimes("2026-12-31","23:56").options[0].dueTime,"00:06");
const prep=localEntry("明天上午九点半带孩子去医院复查，记得带医保卡和上次的检查报告",saturday);
assert.deepEqual(prep.schedule.checklist.map(x=>x.text),["医保卡","上次的检查报告"]);
assert.equal(reminderHint({...prep,schedule:{hint:"带上两份资料",icon:"health"}},20,false).text,"带上两份资料");
function installSmart(quick) {
  const state=window.todoFixture,api=window.__TAURI_INTERNALS__,native=api.invoke;
  state.recognitions=[];
  state.linkHandoffs=[];
  state.bugPreviews=[];
  state.bugStarts=[];
  state.directLinkCalls=[];
  state.preferences={ready:true,mode:"hybrid",providerLabel:"本地测试模型",autoSend:false,
    dailyPlan:true,learn:true,revision:1,profileRevision:3};
  state.response={title:"提交年终总结",dueDate:"2027-01-01",dueTime:"17:00",
    schedule:{planDate:"2026-12-30",icon:"document",remindBefore:30,hint:"核对署名和附件",
      checklist:[{text:"打印材料",done:false},{text:"核对附件",done:false}]},note:"请确认下班时间"};
  if (quick) {
    api.metadata.currentWindow.label=api.metadata.currentWebview.label="quick-entry";
    api.transformCallback=()=>1;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
  }
  api.invoke=async(cmd,args={})=>{
    if(cmd==="read_smart_prefs")return structuredClone(state.preferences);
    if(!quick && cmd==="main_yunxiao_preview"){
      state.bugPreviews.push(structuredClone(args));
      await new Promise(resolve=>{state.finishPreview=resolve;});
      delete state.finishPreview;
      return {number:"BMS-218", title:"校验后台读取", status:"待处理", opened:false,
        via:"chrome", plannedStart:"2026-12-27", plannedFinish:"2027-01-05", effortMinutes:0,
        startStatus:"处理中", doneStatus:"已完成", token:"a".repeat(32), pasteWorklog:false, ...state.bugOverride};
    }
    if(!quick && cmd==="main_yunxiao_start"){
      state.bugStarts.push(structuredClone(args));
      if(state.bugFailure)throw state.bugFailure;
      return null;
    }
    if(!quick && cmd==="show_quick_entry"){
      state.linkHandoffs.push(structuredClone(args));
      if(state.holdLink)await new Promise(resolve=>{state.releaseLink=resolve;});
      if(state.failLink)throw "模拟快速录入不可用";
      return;
    }
    if(!quick && ["quick_link_preview","quick_yunxiao_preview","quick_yunxiao_start","quick_check_chrome","open_task_link"].includes(cmd)){
      state.directLinkCalls.push(cmd);
      throw Error("The main window may not use quick-entry commands");
    }
    if(cmd==="recognize_entry"){
      state.recognitions.push(structuredClone(args));
      if(state.fail)throw "今日 AI 次数已用完";
      if(state.hold)await new Promise(resolve=>{state.release=resolve;});
      return structuredClone(state.response);
    }
    if(quick) {
      if(cmd==="quick_entry_search")return structuredClone(state.tasks.filter(t=>t.title.includes(args.query)));
      if(cmd==="quick_entry_appearance")return {material:"mica",theme:"dark",surface:"system",remindersEnabled:true};
      if(cmd==="quick_entry_submit"){
        state.calls.push(JSON.parse(JSON.stringify(args)));
        return;
      }
      if(cmd==="plugin:event|listen")return 1;
      if(["quick_entry_expand","hide_quick_entry","plugin:event|unlisten"].includes(cmd))return;
    } else if(cmd==="mutate_tasks" && args.operation.type==="mergeDraft"){
      state.calls.push(JSON.parse(JSON.stringify(args)));
      return state.tasks;
    }
    return native(cmd,args);
  };
}
async function checkLinkPrefixes(page,input,btn,shot){
  const before=await page.evaluate(()=>{
    const state=window.todoFixture;
    Object.assign(state.preferences,{mode:"ai",ready:true,autoSend:true});
    state.preferences.revision++;
    window.dispatchEvent(new Event("smart-prefs-changed"));
    return [state.recognitions.length,state.calls.length];
  });
  await input.fill("普通文字");
  await btn("发送本条给 AI").waitFor();
  for(const prefix of ["h","ht","htt","http","https","w","ww","www"," \u200bHtTpS "," WWW "]){
    await input.fill(prefix);
    assert.equal(await btn("发送本条给 AI").count(),0,prefix);
    assert.equal(await page.getByText(/请核对链接/).count(),0,prefix);
    await page.clock.fastForward(900);
    assert.equal(await page.getByText("AI 建议",{exact:true}).count(),0,prefix);
  }
  await shot("link-prefix");
  assert.deepEqual(await page.evaluate(()=>[window.todoFixture.recognitions.length,window.todoFixture.calls.length]),before);
  for(const text of ["hello","http工作","www 资料整理"]){
    await input.fill(text);
    await btn("发送本条给 AI").waitFor();
  }
  await page.clock.fastForward(900);
  assert.equal(await page.evaluate(()=>window.todoFixture.recognitions.at(-1).text),"www 资料整理");
  await input.fill("");
}
async function checkWindowsBugPaste(browser, base) {
  const page = await browser.newPage({ viewport: { width: 360, height: 460 }, permissions: ["clipboard-write"] });
  await page.addInitScript({ content: `(${installDesktopFixture.toString()})();(${installSmart.toString()})(false);
    Object.defineProperty(navigator, "platform", { value: "Win32" });` });
  await page.goto(base);
  const input = page.getByRole("textbox", { name: "添加待办", exact: true });
  const url = "https://devops.aliyun.com/projex/project/team_8/bug/BMS-218";
  await input.fill("");
  await page.evaluate(value => navigator.clipboard.writeText(value), url);
  await input.press("ControlOrMeta+v");
  await page.getByText("云效缺陷", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), url);
  assert.deepEqual(await page.evaluate(() => window.todoFixture.linkHandoffs), []);
  await page.getByRole("button", { name: "在快速录入中读取", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => {
    const { bugPreviews, bugStarts, linkHandoffs } = window.todoFixture;
    return [bugPreviews, bugStarts, linkHandoffs];
  }), [[], [], [{ link: url }]]);
  await page.close();
  console.log("PASS Windows paste waits for explicit quick entry without invoking the Mac browser bridge");
}
async function checkMainBugPaste(browser, base) {
  const context = await browser.newContext({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai", permissions: ["clipboard-write"] });
  const page = await context.newPage();
  await page.clock.install({ time: new Date("2026-12-29T03:00:00Z") });
  await page.addInitScript({ content: `(${installDesktopFixture.toString()})();(${installSmart.toString()})(false);
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });` });
  await page.goto(base);
  page.setDefaultTimeout(6000);
  const input = page.getByRole("textbox", { name: "添加待办", exact: true });
  const url = "https://devops.aliyun.com/projex/project/team_8/bug/BMS-218";
  await input.fill(url);
  await page.getByText("云效缺陷", { exact: true }).waitFor();
  await input.selectText();
  await input.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, url);
  assert.deepEqual(await page.evaluate(() => window.todoFixture.bugPreviews), []);
  await input.fill("");
  await page.evaluate(() => { window.todoFixture.bugOverride = { token: "", blocked: "该缺陷仅可预览" }; });
  await page.evaluate(value => navigator.clipboard.writeText(value), url);
  await input.press("ControlOrMeta+v");
  await page.waitForFunction(() => !!window.todoFixture.finishPreview);
  await input.selectText();
  await input.press("ControlOrMeta+v");
  await page.keyboard.down("Enter");
  await page.evaluate(() => window.todoFixture.finishPreview());
  await page.getByText(/校验后台读取/).waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.deepEqual(await page.evaluate(() => window.todoFixture.calls), [], "读取完成时长按回车不能创建待办");
  assert.deepEqual(await page.evaluate(() => window.todoFixture.bugStarts), [], "受限预览不得启动联动");
  assert.equal(await input.inputValue(), url);
  assert.ok(await input.evaluate(el => document.activeElement === el));
  assert.ok(await page.locator(".todo").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  if(process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/smart-main-bug-paste.png"});
  await input.fill("");
  await page.getByText(/校验后台读取/).waitFor({ state: "detached" });
  await page.evaluate(() => { delete window.todoFixture.bugOverride; });
  await input.press("ControlOrMeta+v");
  await page.waitForFunction(() => !!window.todoFixture.finishPreview);
  await input.fill("新的草稿");
  await page.evaluate(() => window.todoFixture.finishPreview());
  assert.equal(await input.inputValue(), "新的草稿");
  assert.equal(await page.getByText(/校验后台读取/).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.todoFixture.bugStarts), [], "失效的预览不得启动联动");

  await page.evaluate(() => { window.todoFixture.bugOverride = {
    token: "", blocked: "状态或计划日期为只读，无法操作",
  }; });
  await input.selectText();
  await input.press("ControlOrMeta+v");
  await page.waitForFunction(() => !!window.todoFixture.finishPreview);
  await page.evaluate(() => window.todoFixture.finishPreview());
  await page.getByRole("alert").filter({ hasText: "仅可预览。状态或计划日期为只读，无法操作" }).waitFor();
  await page.getByText("当前状态「待处理」", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), url);
  assert.deepEqual(await page.evaluate(() => window.todoFixture.bugStarts), []);
  await page.evaluate(() => { delete window.todoFixture.bugOverride; });
  await input.fill("");
  await input.selectText();
  await input.press("ControlOrMeta+v");
  await page.waitForFunction(() => !!window.todoFixture.finishPreview);
  await input.selectText();
  await input.press("ControlOrMeta+v");
  await page.evaluate(() => window.todoFixture.finishPreview());
  await page.waitForFunction(() => window.todoFixture.bugStarts.length > 0);
  const starts = await page.evaluate(() => window.todoFixture.bugStarts);
  const { id, operationId } = starts[0];
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.match(operationId, /^[a-f0-9]{32}$/);
  assert.notEqual(id, operationId);
  assert.deepEqual(starts, [{ token: "a".repeat(32), day: "2026-12-29", id, operationId }]);
  assert.equal(await input.inputValue(), "");
  assert.ok(await input.evaluate(el => document.activeElement === el));
  assert.deepEqual(await page.evaluate(() => {
    const state = window.todoFixture;
    return [state.bugPreviews, state.linkHandoffs, state.directLinkCalls, state.recognitions, state.calls];
  }), [Array(4).fill({ url }), [], [], [], []]);
  await page.getByText(/云效缺陷.*已复用原标签。已建待办，状态和日期等待同步，不登记工时/).waitFor();
  for (const [failure, message] of [["YUNXIAO_REJECTED: 预览已失效", /预览已失效/], ["模拟回执丢失", /未确认/]]) {
    await input.fill("");
    const before = await page.evaluate(reason => {
      window.todoFixture.bugFailure = reason;
      return window.todoFixture.bugStarts.length;
    }, failure);
    await input.press("ControlOrMeta+v");
    await page.waitForFunction(() => !!window.todoFixture.finishPreview);
    await page.evaluate(() => window.todoFixture.finishPreview());
    await page.getByRole("alert").filter({ hasText: message }).waitFor();
    await page.clock.fastForward(32_000);
    assert.equal(await input.inputValue(), url);
    assert.equal(await page.evaluate(() => window.todoFixture.bugStarts.length), before + 1);
  }
  assert.ok(await input.evaluate(el => el.readOnly), "回执不明时不能替换原请求");
  await page.evaluate(() => { delete window.todoFixture.bugFailure; });
  await page.getByRole("button", { name: "重试保存" }).click();
  const attempts = await page.evaluate(() => window.todoFixture.bugStarts);
  assert.deepEqual(attempts.at(-1), attempts.at(-2), "只有手动重试才可重放原请求");
  assert.equal(await input.inputValue(), "");
  const task = url.replace("/bug/", "/task/");
  await page.evaluate(async value => {
    window.todoFixture.bugOverride = { startStatus: "进行中", plannedStart: null, pasteWorklog:true };
    await navigator.clipboard.writeText(value);
  }, task);
  await input.press("ControlOrMeta+v");
  await page.waitForFunction(() => !!window.todoFixture.finishPreview);
  await page.getByText(/正在后台读取云效任务.*按粘贴设置处理/).waitFor();
  await page.evaluate(() => window.todoFixture.finishPreview());
  await page.getByText(/云效任务.*已建待办.*首次完成时登记工时，请保留原标签/).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.deepEqual(await page.evaluate(() => {
    const state = window.todoFixture;
    return [state.bugPreviews.at(-1), state.bugStarts.length, state.directLinkCalls, state.recognitions, state.calls];
  }), [{ url: task }, attempts.length + 1, [], [], []]);
  await page.evaluate(async value => {
    delete window.todoFixture.bugOverride;
    await navigator.clipboard.writeText(value);
  }, url);
  const afterTask = await page.evaluate(() => window.todoFixture.bugStarts);
  // A selection changed in another WebView invalidates an in-flight paste.
  const prefs = await context.newPage();
  await prefs.goto(base);
  await prefs.evaluate(() => localStorage.setItem("todo.yunxiao.browser", "edgeDev"));
  await page.bringToFront();
  await input.fill("");
  await input.press("ControlOrMeta+v");
  await page.waitForFunction(() => !!window.todoFixture.finishPreview);
  assert.deepEqual(await page.evaluate(() => window.todoFixture.bugPreviews.at(-1)), {url, browser:"edgeDev"});
  await prefs.evaluate(() => {
    localStorage.setItem("todo.yunxiao.browser", "brave:" + crypto.randomUUID().replaceAll("-", ""));
  });
  // Require two separate storage notifications, even on a fast renderer.
  await page.getByRole("button", { name: /云效浏览器.*Brave/ }).waitFor();
  await page.getByText(/云效浏览器已变更/).waitFor();
  await prefs.evaluate(() => {
    localStorage.setItem("todo.yunxiao.browser", "edgeDev:" + crypto.randomUUID().replaceAll("-", ""));
  });
  await page.getByRole("button", { name: /云效浏览器.*Edge Dev/ }).waitFor();
  await page.getByText(/云效浏览器已变更/).waitFor();
  await page.evaluate(() => window.todoFixture.finishPreview());
  await page.clock.fastForward(900);
  assert.deepEqual(await page.evaluate(() => window.todoFixture.bugStarts), afterTask);
  assert.equal(await input.inputValue(), url);
  await context.close();
  console.log("PASS main Chrome paste links once in place, no focus transfer, AI or extra writes");
}
async function checkMainLinkHandoff(page,input,btn,shot){
  const url="https://www.baidu.com";
  const bug="https://devops.aliyun.com/projex/project/team_8/bug/BMS-218";
  const task=bug.replace("/bug/","/task/");
  const read=btn("在快速录入中读取");
  const before=await page.evaluate(()=>[window.todoFixture.recognitions.length,window.todoFixture.calls.length]);
  const host = "reports.engineering.example.org";
  const deepLink = "https://" + host + "/projects/weekly/2027/01?view=review#status";
  await input.fill(deepLink);
  const domain = page.getByText(host,{exact:true});
  await domain.waitFor();
  assert.ok(await domain.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  assert.equal(await input.inputValue(), deepLink);
  await shot("link-host");
  await input.fill("");
  await input.pressSequentially(url);
  await read.waitFor();
  await page.waitForTimeout(940);
  assert.equal(await btn("发送本条给 AI").count(),0);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.linkHandoffs),[]);
  await page.evaluate(()=>{window.todoFixture.holdLink=true;});
  await read.dblclick();
  await page.waitForFunction(()=>!!window.todoFixture.releaseLink);
  assert.ok(await read.isDisabled());
  await page.evaluate(()=>{window.todoFixture.holdLink=false;window.todoFixture.releaseLink();});
  assert.equal(await input.inputValue(),url);
  await input.fill("  "+bug+" ");
  await page.getByText("云效缺陷",{exact:true}).waitFor();
  await shot("link-bug");
  await read.click();
  assert.equal(await input.inputValue(),"  "+bug+" ");
  await input.fill(task);
  await page.getByText("云效任务",{exact:true}).waitFor();
  await read.click();
  assert.equal(await input.inputValue(),task);
  const typo="https：//www.baidu.com";
  await input.fill(typo);
  await page.waitForTimeout(940);
  assert.equal(await read.count(),0);
  assert.equal(await input.inputValue(),typo);
  await page.getByTitle(url,{exact:true}).waitFor();
  await shot("link-correction");
  await btn("修正网址").click();
  assert.equal(await input.inputValue(),url);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.linkHandoffs),[{link:url},{link:bug},{link:task}]);
  await page.evaluate(()=>{window.todoFixture.failLink=true;});
  await read.click();
  await page.getByRole("alert").filter({hasText:"未能打开快速录入"}).waitFor();
  assert.equal(await input.inputValue(),url);
  await shot("link-error");
  assert.deepEqual(await page.evaluate(()=>{
    const state=window.todoFixture;
    return [state.recognitions.length,state.calls.length,state.directLinkCalls,state.linkHandoffs];
  }),[...before,[],[{link:url},{link:bug},{link:task},{link:url}]]);
  await btn("添加新任务").click();
  await page.waitForFunction(url=>window.todoFixture.calls.at(-1)?.operation?.title===url,url);
  assert.equal(await page.getByText(/未能打开快速录入/).count(),0);
  assert.equal(await input.inputValue(),"");
  console.log("PASS main link handoff, explicit correction, retained input, no automatic AI or write");
}
const server=await createServer({server:{host:"127.0.0.1",port:0,strictPort:false},logLevel:"error"});
let browser;
try {
  await server.listen();
  browser=await chromium.launch(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{});
  await checkWindowsBugPaste(browser,server.resolvedUrls.local[0]);
  await checkMainBugPaste(browser,server.resolvedUrls.local[0]);
  for(const quick of [false,true]){
    const page=await browser.newPage({viewport:{width:quick?320:360,height:quick?366:460},timezoneId:"Asia/Shanghai",colorScheme:quick?"dark":"light"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));

    await page.clock.install({time:new Date("2026-12-26T01:30:00Z")});
    await page.clock.setFixedTime(new Date("2026-12-26T01:30:00Z"));
    const seed=[{id:"old",title:"开会",dueDate:"2026-12-26",dueTime:"09:30",priority:"high",completed:false,createdOrder:1}];
    await page.addInitScript({content:"("+installDesktopFixture.toString()+")("+JSON.stringify(seed)+");("+installSmart.toString()+")("+quick+");"});
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator(quick?".quick":".todo").waitFor();
    page.setDefaultTimeout(7000);
    const btn=name=>page.getByRole("button",{name,exact:true});
    const input=quick?page.getByRole("combobox"):page.getByRole("textbox",{name:"添加待办",exact:true});
    const calls=()=>page.evaluate(()=>window.todoFixture.recognitions);
    const shot=async name=>{
      const surface=page.locator(quick?".quick":".todo");
      assert.ok(await surface.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      if(process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/smart-"+(quick?"quick-":"main-")+name+".png"});
    };
    if(!quick) {
      await page.getByRole("button",{name:/今日推荐/}).click();
      await btn("采纳为今日重点：开会").click();
      await btn("取消今日重点：开会").waitFor();
    }
    await input.fill("明天下午三点开会");
    await btn("合并").waitFor();
    await shot("merge");
    await btn("保留原文").click();
    await btn("合并").waitFor({state:"detached"});
    if(quick)await page.getByRole("listbox").waitFor({state:"detached"});
    await input.fill("明天下午三点开会，提前20分钟提醒");
    await btn("合并").click();
    await page.waitForFunction(()=>window.todoFixture.calls.some(call=>call.operation?.type==="mergeDraft" || call.merge));
    const merge=await page.evaluate(()=>window.todoFixture.calls.at(-1));
    assert.equal((merge.operation??merge.merge).expected.id,"old");
    assert.equal((merge.operation??merge.merge).item.schedule.remindBefore,20);
    const text="周五下班前交年终总结，周三提醒我开始写";
    await input.fill(text);
    await btn("发送本条给 AI").waitFor();
    assert.equal((await calls()).length,0);
    await btn("发送本条给 AI").click();
    await page.getByText("请确认下班时间").waitFor();
    assert.equal((await calls())[0].text,text);
    assert.deepEqual(Object.keys((await calls())[0]).sort(),["approved","profileRevision","requestId","revision","text"]);
    await shot("result");
    await btn("核对识别结果").click();
    const checklistDialog=page.getByRole("dialog",{name:"核对识别结果"});
    const beforeChecklist=await page.evaluate(()=>window.todoFixture.calls.length);
    await checkChecklistIme(page,checklistDialog,quick?"review-quick":"review-main");
    await checklistDialog.getByRole("button",{name:"添加步骤",exact:true}).click();
    await checklistDialog.getByLabel("准备事项 3",{exact:true}).fill("取消前未保存的准备事项");
    await checklistDialog.getByRole("button",{name:"取消",exact:true}).click();
    await checklistDialog.waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),beforeChecklist,"cancel recognition checklist must not write");
    await btn("核对识别结果").click();
    assert.equal(await checklistDialog.getByLabel("准备事项 3",{exact:true}).count(),0,"cancelled draft must not survive reopen");
    await page.getByLabel("准备事项 1",{exact:true}).fill("准备签字材料");
    await shot("review");
    await btn("应用到草稿").click();
    await input.dispatchEvent("compositionstart");
    await input.dispatchEvent("compositionend");
    await page.getByText("已调整",{exact:true}).waitFor();
    await input.press("Enter");
    await page.waitForFunction(()=>window.todoFixture.calls.at(-1)?.items || window.todoFixture.calls.at(-1)?.operation?.items);
    const saved=await page.evaluate(()=>window.todoFixture.calls.at(-1));
    const item=(saved.operation??saved).items[0];
    assert.equal(item.schedule.planDate,"2026-12-30");
    assert.equal(item.schedule.checklist[0].text,"准备签字材料");
    assert.equal(item.schedule.hint,"核对署名和附件");
    if(!quick){
      await btn("查看安排：提交年终总结").click();
      await page.getByLabel("勾选步骤 1").check();
      await btn("保存安排").click();
      await page.waitForFunction(()=>window.todoFixture.tasks.at(-1)?.schedule?.checklist?.[0].done);
      await page.getByRole("button",{name:/调整日期 提交年终总结/}).click();
      await btn("10 分钟后").click();
      await page.waitForFunction(()=>window.todoFixture.tasks.at(-1)?.dueTime==="09:40");
      await btn("撤销").click();
      await page.waitForFunction(()=>window.todoFixture.tasks.at(-1)?.dueTime==="17:00");
    }
    await input.fill(text);
    await btn("发送本条给 AI").click();
    await btn("核对识别结果").waitFor();
    assert.equal((await calls()).length,1,"同一时分的同一请求命中内存缓存");
    await page.evaluate(()=>{window.todoFixture.hold=true;});
    await input.fill("这是将被替换的旧草稿");
    await btn("发送本条给 AI").click();
    await page.waitForFunction(()=>!!window.todoFixture.release);
    await input.fill("另外一条草稿");
    await page.evaluate(()=>{window.todoFixture.release();window.todoFixture.hold=false;window.todoFixture.fail=true;});
    await btn("发送本条给 AI").click();
    await page.getByText(/今日 AI 次数已用完/).waitFor();
    assert.equal(await input.inputValue(),"另外一条草稿");
    await page.evaluate(()=>{
      const f=window.todoFixture;
      f.preferences.autoSend=true;f.preferences.revision++;f.fail=false;
      window.dispatchEvent(new Event("smart-prefs-changed"));
    });
    const count=(await calls()).length;
    await input.fill("明天下午三点开会");
    await page.waitForTimeout(940);
    assert.equal((await calls()).length,count);
    await input.fill("帮我安排下周的项目复盘");
    await input.dispatchEvent("compositionstart");
    await page.waitForTimeout(900);
    assert.equal((await calls()).length,count);
    await input.dispatchEvent("compositionend");
    await page.waitForFunction(n=>window.todoFixture.recognitions.length>n,count);
    assert.equal((await calls()).at(-1).approved,false);
    await page.clock.setFixedTime(new Date("2026-12-26T15:40:00Z"));
    await page.evaluate(()=>{window.todoFixture.response={title:"拿快递",dueDate:"2026-12-27",dueTime:"00:10"};});
    await input.fill("半小时后提醒我拿快递");
    await btn("发送本条给 AI").click();
    await btn("核对识别结果").waitFor();
    const dialog=page.getByRole("dialog",{name:"核对识别结果"});
    const title=dialog.getByLabel("任务名称");
    await btn("核对识别结果").click();
    await title.fill("我编辑的快递草稿");
    await page.clock.setFixedTime(new Date("2026-12-26T16:14:00Z"));
    await page.getByText("日期已变化，请重新核对时间").waitFor({state:"attached"});
    assert.ok(await dialog.isVisible(),"切换日期时应保留核对中的草稿");
    assert.equal(await title.inputValue(),"我编辑的快递草稿");
    await dialog.getByRole("alert").filter({hasText:/日期已变化/}).waitFor();
    await dialog.getByRole("button",{name:"取消"}).click();
    await input.press("Enter");
    await page.waitForFunction(()=> {
      const latest=window.todoFixture.calls.at(-1);
      return (latest?.operation??latest)?.dueTime==="00:44";
    });
    await input.fill("安排下次拿件");
    await btn("发送本条给 AI").click();
    await btn("核对识别结果").click();
    await title.fill("手改后保存的事项");
    const requests=(await calls()).length;
    await page.evaluate(()=>{
      const prefs=window.todoFixture.preferences;
      prefs.profileRevision++;
      prefs.ready=false;
      window.dispatchEvent(new Event("smart-prefs-changed"));
    });
    await dialog.getByRole("alert").filter({hasText:/识别设置/}).waitFor();
    assert.equal(await title.inputValue(),"手改后保存的事项");
    await btn("应用到草稿").click();
    await input.press("Enter");
    await page.waitForFunction(()=>{
      const latest=window.todoFixture.calls.at(-1);
      return (latest?.operation??latest)?.title==="手改后保存的事项";
    });
    assert.equal((await calls()).length,requests);
    await checkLinkPrefixes(page,input,btn,shot);
    if(!quick) await checkMainLinkHandoff(page,input,btn,shot);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log("PASS smart entry, local fallback, merged draft, preview, exact payload, cache, late response and IME",quick?"quick":"main");
  }
} finally {await browser?.close();await server.close();}
