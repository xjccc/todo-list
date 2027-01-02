import { checkQuickLink } from "./quick-link.mjs";
import { checkWindowChoice } from "./quick-window-choice.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { installDesktopFixture } from "./desktop-fixture.mjs";
import { verifyBatchList } from "./batch-list-ui.mjs";
import { validCalendarDate, validClockTime } from "../src/tasks.ts";
import { parseQuickDeadline, parseEntry } from "../src/quickDeadline.ts";
for(const valid of ["0001-01-01","9999-12-31","2000-02-29","2024-02-29"]) {
  assert.equal(validCalendarDate(valid),true,valid);
}
for(const invalid of ["","0000-01-01","10000-01-01","1900-02-29","2026-02-29","2026-02-31","2026-04-31","2026-00-01","2026-01-00","2026-01-32","2026-1-01","2026-01-01\n","💥26-12-22"]) {
  assert.equal(validCalendarDate(invalid),false,invalid);
}
for(const valid of ["00:00","09:30","23:59"])assert.ok(validClockTime(valid),valid);
for(const invalid of ["","0:00","24:00","12:60","10:00:00","09:30\n"])assert.equal(validClockTime(invalid),false,invalid);
const quickDates = new Map([
  ["喝水 9:30", ["喝水", "09:30", 0]], ["下午三点开会", ["开会", "15:00", 0]],
  ["明天 9点半交报告", ["交报告", "09:30", 1]], ["后天晚上8点整理", ["整理", "20:00", 2]],
  ["中午12:15吃饭", ["吃饭", "12:15", 0]], ["下午12点开会", ["开会", "12:00", 0]],
]);
for (const [input, expected] of quickDates) assert.deepEqual(parseQuickDeadline(input), {title:expected[0],dueTime:expected[1],daysAhead:expected[2]}, input);
for (const input of ["明天的计划", "9:30到10:30会议", "24:00开会", "明天和后天安排", "会议 9:30 10:00"]) {
  assert.equal(parseQuickDeadline(input), null, input);
}
const saturday = new Date(2026, 11, 26, 23, 45);
// A Monday distinguishes next Friday from this Friday, including at the year boundary.
const monday = new Date(2026, 11, 28, 8, 30);
for (const week of ["周", "星期", "礼拜"]) {
  for (const prefix of ["下", "下个", "下一个"]) {
    const when = prefix + week + "五9点";
    for (const input of [when + "开会", "开会 " + when]) {
      assert.deepEqual(parseEntry(input,monday), {title:"开会",dueDate:"2027-01-08",dueTime:"09:00"}, input);
    }
  }
  for (const prefix of ["上个", "上一个", "每个", "下下个", "每两", "隔"]) {
    const input = "开会 " + prefix + week + "一9点";
    assert.equal(parseEntry(input,monday),null,input);
  }
}
const entries = [
  ["今天下午三点开会，提前15分钟提醒", "开会", "2026-12-26", "15:00", 15],
  ["明天下午三点前交周报", "交周报", "2026-12-27", "15:00"],
  ["明天交周报", "交周报", "2026-12-27", null],
  ["提交材料 明天", "提交材料", "2026-12-27", null],
  ["周五交报告", "交报告", "2027-01-01", null],
  ["明天九点整开会", "开会", "2026-12-27", "09:00", undefined, true],
  ["明天九点整理材料", "整理材料", "2026-12-27", "09:00"],
  ["下礼拜一九点开会", "开会", "2026-12-28", "09:00"],
  ["坐2号线 8:30", "坐2号线", "2026-12-26", "08:30"],
  ["下周一9点开会", "开会", "2026-12-28", "09:00"],
  ["下周一九点开会", "开会", "2026-12-28", "09:00"],
  ["星期二八点交作业", "交作业", "2026-12-29", "08:00"],
  ["周一9点半复诊", "复诊", "2026-12-28", "09:30", undefined, true],
  ["整理资料 下星期三十一点", "整理资料", "2026-12-30", "11:00"],
  ["检查资料 下周一上午九点半", "检查资料", "2026-12-28", "09:30"],
  ["下周日 11:20 复诊，提前半小时提醒", "复诊", "2027-01-03", "11:20", 30],
  ["半小时后回电话", "回电话", "2026-12-27", "00:15"],
  ["二十分钟后提醒我喝水", "喝水", "2026-12-27", "00:05"],
  ["取餐 20分钟后", "取餐", "2026-12-27", "00:05"],
  ["下午三点之前提交代码", "提交代码", "2026-12-26", "15:00"],
  ["明天上午9点前往医院", "前往医院", "2026-12-27", "09:00"],
  ["今天 9 点开会", "开会", "2026-12-26", "09:00"],
  ["明天上午 9 点半交报告", "交报告", "2026-12-27", "09:30", undefined, true],
  ["下星期二 9 点 45 分开会", "开会", "2026-12-29", "09:45", undefined, true],
  ["取资料 下午三 点", "取资料", "2026-12-26", "15:00"],
  ["明天9点半导体会议", "导体会议", "2026-12-27", "09:30", undefined, true],
  ["明天9点半天培训", "天培训", "2026-12-27", "09:30", undefined, true],
  ["上午9点钟表店取表", "表店取表", "2026-12-26", "09:00", undefined, true],
  ["9点15分公司开会", "公司开会", "2026-12-26", "09:15", undefined, true],
  ["明天9:30 半导体会议", "半导体会议", "2026-12-27", "09:30"],
  ["明天09:00，半导体会议", "半导体会议", "2026-12-27", "09:00"],
  ["明天9点，半导体会议", "半导体会议", "2026-12-27", "09:00"],
  ["明天9点半 交报告", "交报告", "2026-12-27", "09:30"],
  ["明天9点整点报时", "整点报时", "2026-12-27", "09:00"],
  ["交报告 明天9点半前", "交报告", "2026-12-27", "09:30"],
  ["9:15 分公司开会", "分公司开会", "2026-12-26", "09:15"],
  ["9:30 半天培训", "半天培训", "2026-12-26", "09:30"],
  ["9:30 秒表校准", "秒表校准", "2026-12-26", "09:30"],
  ["9:30 点心制作", "点心制作", "2026-12-26", "09:30"],
  ["9:30 分到10组", "分到10组", "2026-12-26", "09:30"],
];
for (const [input,title,dueDate,dueTime,remindBefore,needsBoundaryReview] of entries) {
  assert.deepEqual(parseEntry(input,saturday),
    { title, dueDate, dueTime, ...(remindBefore ? {remindBefore} : {}), ...(needsBoundaryReview ? {needsBoundaryReview} : {}) }, input);
}
for (const text of ["明天的计划", "明天和后天开会", "下周开会 9:30", "每周五写报告", "开会 每周五下午三点",
  "27日去机场 8:30", "15号开会 9:30", "下礼拜一开会 9:30", "9:00 二十七号交材料", "上礼拜三九点开会",
  "明晚开会 19:00", "下个月开会 9:30", "两周后开会 9:00", "9点下月交报告", "10:00 3个星期后取票",
  "下周一25点开会", "周二9点到10点会议", "开会9点周二", "下周一9点开会周二",
  "大后天", "交周报 大后天", "开会 上星期二", "送材料 下下星期二", "收件 下下周一 9 点",
  "明天25点开会", "开会 9:30–10:00", "今天下午三点开会 提前8天提醒", "明天开会 提前30分钟提醒",
  "9点半到10点开会", "9:30 10", "9:30 分", "9点半刻开会",
  "9:30 半到10", "9:30 分到10", "9:30 半 到 10", "9:30 半至10",
  "9:30 分-10", "9:30 分～10", "9:30 点半", "9:30 点钟", "9:30 点整",
  "9:30 分钟", "9:30 半刻", "9:30 点 半", "9:30 分 钟", "9:30 分10",
  "9:30 点半到10", "9:30 分钟至10", "9:30 点半10",
  "明天 20分钟后回电话", "两小时后开会 9:30", "明天开会\n下午三点交材料", "今天", "0分钟后联系"]) {
  assert.equal(parseEntry(text, saturday), null, text);
}
const port=Number(process.env.TODO_QUICK_TEST_PORT||1437),base="http://127.0.0.1:"+port;
const server=spawn(process.execPath,["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port",String(port),"--strictPort"],{stdio:"inherit"});
let browser;
function contrastRatio(a,b) {
  function luminance(color) {
    const [r,g,b]=color.map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
    return 0.2126*r+0.7152*g+0.0722*b;
  }
  const first=luminance(a),second=luminance(b);
  return (Math.max(first,second)+0.05)/(Math.min(first,second)+0.05);
}
function fixture(){
  window.isTauri=true;
  const state=window.quickFixture={calls:[],tasks:[],receipts:new Map(),callbacks:new Map(),events:new Map(),next:0,hidden:0,hideCalls:[],searchCalls:[],editCalls:[],expands:[],searchDelays:{},failAfterCommit:false,rejectNextEditDate:false,failHide:false,appearance:{material:"liquidGlass",theme:"system",surface:"system"},appearanceFail:false,appearanceDelay:0};
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:"quick-entry"},currentWebview:{label:"quick-entry"}},
    transformCallback:(handler)=>{const id=++state.next;state.callbacks.set(id,handler);return id;},
    invoke:async(command,args)=>{
      if(command==="plugin:event|listen"){state.events.set(args.event,args.handler);return args.handler;}
      if(command==="plugin:event|unlisten"){state.events.delete(args.event);return null;}
      if(command==="drag_window"){state.dragCount=(state.dragCount??0)+1;return null;}
      if(command==="quick_entry_appearance"){
        const value=structuredClone(state.appearance),fail=state.appearanceFail,delay=state.appearanceDelay;
        if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
        if(fail)throw "模拟外观读取失败";
        return value;
      }
      if(command==="hide_quick_entry"){state.hideCalls.push(structuredClone(args));state.hidden++;if(state.failHide)throw "模拟窗口关闭失败";return null;}
      if(command==="quick_entry_expand"){state.expands.push(structuredClone(args));return null;}
      if(command==="read_smart_prefs" && state.bugs)return {ready:true,mode:"ai",autoSend:true,revision:1,profileRevision:1};
      if(command==="recognize_entry" && state.bugs){state.bugs.ai.push(args.text);throw "模拟识别失败";}
      if(command==="quick_listen_links"){state.onLink=args.onLink;return;}
      if(command==="quick_open_automation_settings"){
        state.settings = (state.settings ?? 0) + 1;
        if (state.settingsFailed) throw "请手动打开系统设置 → 隐私与安全性 → 自动化";
        return;
      }
      if(command==="quick_check_chrome"){
        state.checks = (state.checks ?? 0) + 1;
        (state.checkArgs ??= []).push(structuredClone(args ?? {}));
        if (state.holdCheck) await new Promise(resolve => { state.finishCheck = resolve; });
        if (state.denied) throw "请在系统设置 → 隐私与安全性 → 自动化中允许控制 Google Chrome";
        return;
      }
      if(command==="quick_yunxiao_preview"){
        const {bugs}=state;
        bugs.reads.push(structuredClone(args));
        if(args.via==="api" && bugs.unconfigured)throw "YUNXIAO_NOT_CONFIGURED";
        if(bugs.readError)throw bugs.readError;
        if(bugs.hold)await new Promise(resolve=>{bugs.release=resolve;});
        return {via:args.via,token:bugs.malformed?"invalid":"b".repeat(32),number:"BMS-218",title:"登录页提交校验",
          status:bugs.status??"待处理",startStatus:"处理中",doneStatus:"已完成",
          ...(bugs.dates ? {plannedStart:"2026-12-27",plannedFinish:"2027-01-05"} : {}),
          ...(args.via==="chrome" ? {effortMinutes:0} : {}), ...(args.paste ? {pasteWorklog:false} : {}), ...bugs.override};
      }
      if(command==="quick_yunxiao_start"){
        const {bugs}=state;
        bugs.starts.push(structuredClone(args));
        if(bugs.reject){bugs.reject=false;throw "YUNXIAO_REJECTED: 预览已失效，请重新读取。";}
        const prior=state.receipts.get(args.operationId);
        if(prior && prior!==JSON.stringify(args))throw "重复请求不同";
        state.receipts.set(args.operationId,JSON.stringify(args));
        if(bugs.loseReply){bugs.loseReply=false;throw "模拟启动回执丢失";}
        return null;
      }
      if(command==="quick_entry_search"){
        state.searchCalls.push(args.query);
        const normalized=v=>v.toLowerCase().replace(/\s/g,"");
        const query=normalized(args.query), results=state.tasks.filter(task=>normalized(task.title).includes(query));
        if(state.searchDelays[args.query])await new Promise(resolve=>setTimeout(resolve,state.searchDelays[args.query]));
        if (state.holdNextSearch) {
          state.holdNextSearch = false;
          await new Promise((resolve, reject) => {
            state.finishSearch = fail => {
              delete state.finishSearch;
              if (fail) reject(new Error("搜索失败"));
              else resolve();
            };
          });
        }
        return structuredClone(results);
      }
      if(command==="quick_entry_edit"){
        state.editCalls.push(structuredClone(args));
        const prior=state.receipts.get(args.operationId);
        if(prior){if(prior!==JSON.stringify(args))throw "重复请求不同";return "saved";}
        if(state.rejectNextEditDate){state.rejectNextEditDate=false;return "invalidDate";}
        if(state.rejectNextEditTime){state.rejectNextEditTime=false;return "invalidTime";}
        const index=state.tasks.findIndex(task=>task.id===args.expected.id);
        if(index<0||JSON.stringify(state.tasks[index])!==JSON.stringify(args.expected))return "conflict";
        state.tasks[index]={...state.tasks[index],title:args.title,dueDate:args.dueDate,dueTime:args.dueTime,completed:args.completed};
        state.receipts.set(args.operationId,JSON.stringify(args));
        if(state.failAfterCommit){state.failAfterCommit=false;throw "模拟编辑响应丢失";}
        return "saved";
      }
      if(command==="quick_entry_submit"){
        state.calls.push(structuredClone(args));
        if(state.holdNextSubmit){
          state.holdNextSubmit=false;
          await new Promise(resolve=>{state.releaseSubmit=resolve;});
        }
        if(state.rejectBatch && args.items) {
          state.rejectBatch=false;
          throw "BATCH_REJECTED: 本次没有保存";
        }
        if(!state.receipts.has(args.operationId)){
          state.receipts.set(args.operationId,JSON.stringify(args));
          const items=args.items??[{id:args.id,title:args.title,dueDate:args.dueDate??args.day,dueTime:args.dueTime??null}];
          for(const item of items)state.tasks.push({...item,completed:false,createdOrder:state.tasks.length+1,priority:"normal"});
          if(state.failAfterCommit){state.failAfterCommit=false;throw "模拟保存后响应丢失，请保留当前记录并重试原待办。".repeat(8);}
        }else if(state.receipts.get(args.operationId)!==JSON.stringify(args))throw "重复请求不同";
        return null;
      }
      throw Error("Unexpected IPC: "+command);
    }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
  state.emit=(name)=>state.callbacks.get(state.events.get(name))?.({event:name,payload:null,id:state.events.get(name)});
}

async function checkTimeTitleBoundary(browser) {
  for (const quick of [false, true]) {
    const page = await browser.newPage({ viewport:{width:quick?320:360,height:460}, colorScheme:quick?"dark":"light", timezoneId:"Asia/Shanghai" });
    await page.clock.setFixedTime(new Date("2026-12-26T01:30:00Z"));
    if (quick) await page.addInitScript(fixture);
    else await page.addInitScript(installDesktopFixture, []);
    const state=quick?"quickFixture":"todoFixture";
    await page.goto(base);
    const input=quick?page.getByRole("combobox"):page.getByRole("textbox",{name:"添加待办",exact:true});
    await input.waitFor();
    if (!quick) await page.getByText("本机保存 · 无需联网",{exact:true}).waitFor({state:"attached"});
    const review=page.getByRole("dialog",{name:"核对识别结果"});
    const confirm=page.getByRole("button",{name:"确认解析",exact:true});
    const original=page.getByRole("button",{name:"保留原文",exact:true});
    const tasks=()=>page.evaluate(s=>window[s].tasks.map(({title,dueDate,dueTime})=>[title,dueDate,dueTime]),state);
    const count=()=>page.evaluate(s=>window[s].calls.length,state);
    const ready=async()=>{
      if (quick) await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
      await input.waitFor();
    };
    const expectSaved=async(expected)=>{
      await page.waitForFunction(({state,length})=>window[state].tasks.length===length,{state,length:expected.length});
      assert.deepEqual(await tasks(),expected);
      await ready();
    };

    const raw="明天9点半导体会议";
    await input.fill(raw);
    await confirm.waitFor();
    assert.equal(await input.inputValue(),raw);
    if (quick) {
      await page.waitForFunction(()=>window.quickFixture.expands.at(-1)?.contentHeight>=200);
      const height=await page.evaluate(()=>window.quickFixture.expands.at(-1).contentHeight);
      await page.setViewportSize({width:320,height});
      assert.ok(await page.locator(".quick").evaluate(el=>el.clientWidth>=el.scrollWidth && el.clientHeight>=el.scrollHeight));
    } else {
      assert.ok(await page.locator(".todo").evaluate(el=>el.clientWidth>=el.scrollWidth));
    }
    if (process.env.TODO_BOUNDARY_SHOTS) await page.screenshot({path:process.env.TODO_BOUNDARY_SHOTS + (quick?"-quick.png":"-main.png")});
    if (quick) await page.setViewportSize({width:320,height:460});
    // Composition Enter must not open the review or write a clipped title.
    await input.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,keyCode:229,bubbles:true,cancelable:true}));
    });
    assert.equal(await count(),0);
    assert.equal(await review.count(),0);
    await input.evaluate(el=>el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
    if (quick) await page.waitForFunction(()=>document.querySelector("#quick-title").ariaBusy==="false");
    await input.press("Enter");
    await review.waitFor();
    assert.equal(await count(),0);
    assert.equal(await review.getByLabel("任务名称").inputValue(),"导体会议");
    assert.equal(await review.getByLabel("截止时间").inputValue(),"09:30");
    await review.getByLabel("任务名称").fill("半导体会议");
    await review.getByLabel("截止时间").fill("09:00");
    await review.getByRole("button",{name:"应用到草稿"}).click();
    await review.waitFor({state:"hidden"});
    await input.press("Enter");
    const expected=[["半导体会议","2026-12-27","09:00"]];
    await expectSaved(expected);

    if (quick) {
      // Keep the existing native field-validation gate even when the
      // suggested title also needs a boundary review.
      await input.fill("明天9点半核对资料");
      await page.locator(".schedule .detected").click();
      const date = page.locator('input[type="date"]');
      await date.fill("10000-01-01");
      assert.ok(await date.evaluate(el=>el.validity.rangeOverflow));
      const beforeInvalid = await count();
      await page.getByRole("button",{name:"新建待办",exact:true}).click();
      assert.match(await page.getByRole("alert").innerText(),/截止日期无效/);
      assert.equal(await review.count(),0);
      assert.equal(await count(),beforeInvalid);
      // Correct the invalid date before choosing the raw-text alternative.
      await date.fill("2026-12-27");
      await input.fill("");
    }
    const rawClock="上午9点钟表店取表";
    await input.fill(rawClock);
    await confirm.waitFor();
    await original.click();
    await input.press("Enter");
    expected.push([rawClock,"2026-12-26",null]);
    await expectSaved(expected);

    // The familiar shorthand remains a 09:30 suggestion, while an explicit
    // boundary remains a one-Enter fast path.
    await input.fill("明天9点半交报告");
    await confirm.click();
    await input.press("Enter");
    expected.push(["交报告","2026-12-27","09:30"]);
    await expectSaved(expected);
    await input.fill("明天9:30 半导体项目评审");
    assert.equal(await confirm.count(),0);
    await input.press("Enter");
    expected.push(["半导体项目评审","2026-12-27","09:30"]);
    await expectSaved(expected);

    // Changing the raw text invalidates even an earlier explicit confirmation.
    await input.fill("明天9点半交清单");
    await confirm.click();
    await input.fill("明天9点半天培训");
    await confirm.waitFor();
    const before=await count();
    if (quick) await page.waitForFunction(()=>document.querySelector("#quick-title").ariaBusy==="false");
    await input.press("Enter");
    await review.waitFor();
    assert.equal(await count(),before);
    await review.getByRole("button",{name:"取消",exact:true}).click();
    await original.click();
    await input.press("Enter");
    expected.push(["明天9点半天培训","2026-12-26",null]);
    await expectSaved(expected);

    const paste= "9点15分公司开会\n明天9:30 分公司盘点\n明天9点，半导体会议\n明天9点半天培训";
    await input.evaluate((el,value)=>{
      const data=new DataTransfer();
      data.setData("text/plain",value);
      el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    },paste);
    const batch=page.getByRole("dialog",{name:"批量添加"});
    await batch.waitFor();
    const batchConfirm=batch.getByRole("button",{name:"确认添加 4 项"});
    assert.ok(await batchConfirm.isDisabled());
    assert.equal(await batch.getByLabel("第 2 项标题").inputValue(),"分公司盘点");
    assert.equal(await batch.getByLabel("第 3 项标题").inputValue(),"半导体会议");
    await batch.getByLabel("第 1 项标题").fill("分公司开会");
    await batch.getByRole("region",{name:"待办 1"}).getByRole("button",{name:"确认解析"}).click();
    assert.ok(await batchConfirm.isDisabled(),"另一条歧义未核对");
    await batch.getByRole("region",{name:"待办 4"}).getByRole("button",{name:"保留原文"}).click();
    await batchConfirm.click();
    expected.push(["分公司开会","2026-12-26","09:15"],["分公司盘点","2026-12-27","09:30"],["半导体会议","2026-12-27","09:00"],["明天9点半天培训","2026-12-26",null]);
    await expectSaved(expected);

    if(quick) {
      await input.fill("分公司开会");
      const result=page.getByRole("option",{name:/分公司开会.*09:15/});
      await result.click();
      assert.equal(await page.getByRole("textbox",{name:"标题"}).inputValue(),"分公司开会");
      assert.equal(await page.getByLabel("截止时间",{exact:true}).inputValue(),"09:15");
    } else {
      await page.getByRole("button",{name:"修改：分公司开会",exact:true}).waitFor();
    }
    await page.close();
  }
  console.log("PASS: Chinese time/title boundary at main, quick and both batch saves; explicit confirmation, review edits, original, one-Enter explicit boundary, IME, re-opened quick result.");
}

async function checkEarlyEnter(browser) {
  const page = await browser.newPage({ viewport: { width:320, height:250 }, timezoneId:"Asia/Shanghai" });
  await page.clock.setFixedTime(new Date("2026-12-23T04:00:00Z"));
  await page.addInitScript(fixture);
  await page.goto(base);
  const input = page.getByRole("combobox");
  const calls = () => page.evaluate(() => window.quickFixture.calls.length);
  const waitForSearch = () => page.waitForFunction(() => document.querySelector("#quick-title").ariaBusy === "false");
  async function pressDuringSearch(title) {
    await page.evaluate(() => { window.quickFixture.holdNextSearch = true; });
    await input.fill(title);
    await page.waitForFunction(() => !!window.quickFixture.finishSearch);
    await input.press("Enter");
  }
  const finish = (fail = false) => page.evaluate(value => window.quickFixture.finishSearch(value), fail);

  await pressDuringSearch("查资料");
  assert.equal(await calls(), 0, "搜索返回前不能写入");
  await finish();
  await waitForSearch();
  assert.equal(await calls(), 1, "查询未命中时只需按一次回车");
  await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
  await pressDuringSearch("再查一份资料");
  await input.press("Enter");
  await finish();
  await waitForSearch();
  assert.equal(await calls(), 2, "重复回车也只提交一次");
  await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
  await pressDuringSearch("查资料");
  await finish();
  await page.getByRole("listbox").waitFor();
  assert.equal(await page.locator("#quick-editor").count(), 0, "命中只展示候选");

  await pressDuringSearch("编辑中的文字");
  await input.fill("已改成新标题");
  await waitForSearch();
  await finish();
  await pressDuringSearch("明天开个会");
  await page.getByRole("button", {name:"保留原文"}).click();
  await finish();
  await waitForSearch();
  await pressDuringSearch("选词中");
  await input.dispatchEvent("compositionstart");
  await finish();
  await input.dispatchEvent("compositionend");
  await waitForSearch();
  await pressDuringSearch("搜索出错");
  await finish(true);
  await page.getByRole("alert").waitFor();
  await pressDuringSearch("取消这次添加");
  await input.press("Escape");
  await finish();
  assert.equal(await input.inputValue(), "");
  assert.equal(await calls(), 2, "改字、保留原文、输入法、查询失败或关闭后不能自动创建");
  await page.close();
}
async function checkChromePaste(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 366 }, timezoneId: "Asia/Shanghai", permissions: ["clipboard-write"] });
  await page.clock.install({ time: new Date("2026-12-29T03:00:00Z") });
  await page.addInitScript({ content: `(${fixture.toString()})();
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    window.quickFixture.bugs = { reads: [], starts: [], ai: [], hold: true, dates: true, override: { opened: false } };` });
  await page.goto(base);
  page.setDefaultTimeout(6000);
  const url = "https://devops.aliyun.com/projex/project/demo/bug/BMS-218";
  const input = page.getByRole("combobox");
  const reads = () => page.evaluate(() => window.quickFixture.bugs.reads);
  const paste = async text => {
    await input.selectText();
    await page.evaluate(value => navigator.clipboard.writeText(value), text);
    await input.press("ControlOrMeta+v");
  };
  await input.fill(url);
  await page.getByRole("button", { name: "读取云效缺陷" }).waitFor();
  await input.fill("");
  await input.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, url);
  await input.fill(url.slice(0, -3));
  await input.press("End");
  await page.evaluate(() => navigator.clipboard.writeText("218"));
  await input.press("ControlOrMeta+v");
  assert.equal(await input.inputValue(), url);
  await paste("检查 " + url);
  await page.clock.fastForward(900);
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.ai), [], "混排云效地址也不能自动送给 AI");
  await paste(url + "?query=1");
  assert.deepEqual(await reads(), [], "键入、合成粘贴、只粘贴片段、混合文本和非标准地址均不自动读取");

  await input.fill("");
  await paste(url);
  await page.waitForFunction(() => !!window.quickFixture.bugs.release);
  await input.press("Enter");
  await paste(url);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.quickFixture.emit("quick-entry-focus");
  });
  const request = { url, via: "chrome", paste: true };
  assert.deepEqual(await reads(), [request], "未决的同一链接不能重复读取");
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await input.fill("替换后的草稿 " + url);
  await page.evaluate(() => {
    const bugs = window.quickFixture.bugs;
    bugs.hold = false;
    bugs.release();
  });
  assert.equal(await input.inputValue(), "替换后的草稿 " + url);
  assert.equal(await page.getByText("登录页提交校验").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.starts), [], "旧预览返回时不能启动联动");

  const invalid = [{ opened: true }, { opened: false, token: "invalid" }, { opened: false, token: "" },
    { opened: false, blocked: "页面只读" }, { opened: false, token: "", blocked: " " },
    { opened: false, startStatus: "进行中" }, { opened: false, doneStatus: "已关闭" },
    { opened: false, status: "已完成" },
    { opened: false, pasteWorklog: "true" }, { opened: false, pasteWorklog: null },
    { opened: false, pasteWorklog: true, effortMinutes: null },
    { opened: false, plannedFinish: "2027-02-29" }, {}];
  for (const override of invalid) {
    await input.fill("");
    await page.evaluate(value => { window.quickFixture.bugs.override = value; }, override);
    await paste(url);
    await page.getByRole("alert").filter({ hasText: /信息不完整|本次未联动/ }).waitFor();
    assert.equal(await input.inputValue(), url);
  }
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.starts), [], "预览信息无效时不得联动");
  await input.fill("");
  await page.evaluate(() => {
    window.quickFixture.bugs.override = { opened: false, token: "", blocked: "状态或计划日期为只读，无法操作" };
  });
  await paste(url);
  await page.getByRole("alert").filter({ hasText: "仅可预览。状态或计划日期为只读，无法操作" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "加入并授权本次联动" }).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.starts), [], "页面只读时不得联动");
  await input.fill("选中整条草稿后粘贴");
  await page.evaluate(() => { window.quickFixture.bugs.override = { opened: false }; });
  await paste(url);
  await page.waitForFunction(() => window.quickFixture.bugs.starts.length > 0);
  await page.getByText(/云效缺陷.*已复用原标签。已建待办，状态和日期等待同步，不登记工时/).waitFor();
  const starts = await page.evaluate(() => window.quickFixture.bugs.starts);
  const { id, operationId } = starts[0];
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.match(operationId, /^[a-f0-9]{32}$/);
  assert.notEqual(id, operationId);
  assert.deepEqual(starts, [{ token: "b".repeat(32), day: "2026-12-29", id, operationId }]);
  assert.equal(await input.inputValue(), "");
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  assert.equal(await page.evaluate(() => window.quickFixture.hidden), 0, "粘贴完成不应隐藏快录");
  await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
  assert.equal(await input.inputValue(), "");
  await paste(url + "\n第二项");
  const batch = page.getByRole("dialog", { name: "批量添加" });
  await batch.waitFor();
  assert.deepEqual(await reads(), Array(3 + invalid.length).fill(request));
  assert.deepEqual(await page.evaluate(() => {
    const { bugs, calls } = window.quickFixture;
    return [bugs.starts, bugs.ai, calls];
  }), [starts, [], []]);
  await batch.getByRole("button", { name: "取消" }).click();
  const beforeReject = (await reads()).length;
  await page.clock.pauseAt(new Date("2026-12-29T03:05:00Z"));
  await page.evaluate(() => { window.quickFixture.bugs.reject = true; });
  await paste(url);
  await page.getByRole("alert").filter({ hasText: /预览已失效/ }).waitFor();
  assert.ok(await page.getByRole("button", { name: "读取云效缺陷" }).isDisabled());
  await input.press("Enter");
  await page.evaluate(() => {
    window.quickFixture.bugs.override = { opened: false, token: "c".repeat(32), startStatus: "进行中", plannedStart: null, pasteWorklog: true };
  });
  const nextUrl = url.replace("/bug/", "/task/");
  await paste(nextUrl);
  await page.getByText(/云效任务.*已建待办.*首次完成时登记工时，请保留原标签/).waitFor();
  await page.clock.fastForward(1000);
  assert.deepEqual((await reads()).slice(beforeReject), [request, { ...request, url: nextUrl }]);
  const tokens = await page.evaluate(() => window.quickFixture.bugs.starts.map(item => item.token));
  assert.deepEqual(tokens.slice(starts.length), ["b".repeat(32), "c".repeat(32)],
    "拒绝后 600ms 内全选粘贴新地址应联动一次，不能重试旧地址");
  assert.equal(await input.inputValue(), "");
  await page.clock.resume();
  await page.evaluate(() => { window.quickFixture.bugs.override = { opened: false }; });
  for (const [failure, message] of [["reject", /预览已失效/], ["loseReply", /未确认/]]) {
    await input.fill("");
    await page.evaluate(key => { window.quickFixture.bugs[key] = true; }, failure);
    const before = await page.evaluate(() => window.quickFixture.bugs.starts.length);
    const readCount = (await reads()).length;
    await paste(url + failure);
    await page.getByRole("alert").filter({ hasText: message }).waitFor();
    await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
    await page.clock.fastForward(32_000);
    assert.equal((await reads()).length, readCount + 1, "失败后不能自动重读");
    assert.equal(await page.evaluate(() => window.quickFixture.bugs.starts.length), before + 1, "失败后不能自动重试");
    assert.equal(await input.inputValue(), url + failure);
  }
  await page.close();
  console.log("PASS: trusted Chrome paste starts exactly once, ignores late and invalid previews");
}
async function checkChromeFirstClick(browser) {
  const page = await browser.newPage({ timezoneId: "Asia/Shanghai" });
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date("2026-12-29T03:00:00Z") });
  await page.addInitScript({ content: `(${fixture.toString()})();
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    window.quickFixture.bugs = { reads: [], starts: [], ai: [], hold: true };` });
  // Moving focus to the host blurs the real document while it remains visible.
  // Delay the frame's default focus transfer to model the first macOS click.
  await page.route(base + "/focus-host", route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<button>移出焦点</button><iframe src="/" width="540" height="366"></iframe>',
  }));
  await page.goto(base + "/focus-host");
  const frame = page.frameLocator("iframe");
  const input = frame.getByRole("combobox");
  const button = name => frame.getByRole("button", { name, exact: true });
  const read = button("读取云效缺陷");
  const check = button("检测权限");
  const url = "https://devops.aliyun.com/projex/project/acme_1/bug/BMS-218";
  const reads = () => input.evaluate(() => window.quickFixture.bugs.reads);
  await input.fill(url);
  assert.equal(await read.getAttribute("data-chrome-preview"), "");
  await read.evaluate(node => {
    window.addEventListener("mousedown", event => event.preventDefault(), true);
    node.addEventListener("click", event => {
      window.quickFixture.firstClick = [event.isTrusted, document.hasFocus(), document.visibilityState];
    }, { once: true });
  });
  await page.getByRole("button", { name: "移出焦点" }).click();
  assert.equal(await input.evaluate(() => document.hasFocus()), false);
  await check.evaluate(node => node.click());
  await input.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); });
  await check.click();
  await input.evaluate(() => { delete document.visibilityState; });
  assert.equal(await input.evaluate(() => window.quickFixture.checks ?? 0), 0);
  await check.click();
  await frame.getByText(/系统自动化可用/).waitFor();
  assert.equal(await input.evaluate(() => window.quickFixture.checks), 1);
  assert.deepEqual(await reads(), [], "失焦首击检测只检查权限");
  await page.clock.fastForward(1000);
  await page.getByRole("button", { name: "移出焦点" }).click();
  await read.click();
  assert.deepEqual(await input.evaluate(() => window.quickFixture.firstClick), [true, false, "visible"]);
  assert.deepEqual(await reads(), [{ url, via: "chrome" }]);
  await frame.getByRole("status").filter({ hasText: "正在读取云效缺陷" }).waitFor();
  assert.ok(await read.isDisabled());
  await read.evaluate(node => node.click());
  await page.clock.fastForward(31_000);
  await frame.getByRole("alert").filter({ hasText: "超时" }).waitFor();
  await page.clock.fastForward(1000);
  assert.equal(await read.isEnabled(), true);
  assert.equal((await reads()).length, 1, "等待期间和超时后均不得自动重试");

  await read.evaluate(node => node.click());
  await input.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); });
  await read.click();
  await input.evaluate(() => { delete document.visibilityState; });
  await button("API").click();
  assert.equal(await read.getAttribute("data-chrome-preview"), null);
  await read.click();
  assert.equal((await reads()).length, 1, "失焦时的合成点击、隐藏页和 API 均不能读取");
  await button("Chrome").click();
  await input.evaluate(() => {
    const bugs = window.quickFixture.bugs;
    bugs.hold = false;
    bugs.override = { title: "主动重新读取的结果" };
  });
  await read.click();
  const current = frame.getByText("主动重新读取的结果");
  await current.waitFor();
  await input.evaluate(() => {
    const bugs = window.quickFixture.bugs;
    bugs.override = { title: "已超时的旧结果" };
    bugs.release();
  });
  await page.clock.fastForward(1000);
  assert.ok(await current.isVisible(), "旧请求不得替换新预览");
  const confirm = button("加入并授权本次联动");
  assert.equal(await confirm.getAttribute("data-chrome-preview"), null);
  await confirm.click();
  assert.equal(await input.evaluate(() => document.hasFocus()), false);
  assert.deepEqual(await confirm.evaluate(async node => {
    document.querySelector("#quick-title").focus();
    node.click();
    await Promise.resolve();
    return [document.hasFocus(), node.disabled];
  }), [true, true], "回焦时立即点击仍不得授权");
  assert.deepEqual(await reads(), Array(2).fill({ url, via: "chrome" }));
  assert.deepEqual(await input.evaluate(() => window.quickFixture.bugs.starts), []);
  assert.deepEqual(await input.evaluate(() => window.quickFixture.calls), []);
  await page.close();
  console.log("PASS: unfocused single Chrome read, timeout, late result and focused authorization guard");
}
async function checkChromeRetryDraft(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 366 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript({ content: `(${fixture.toString()})();
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    window.quickFixture.bugs = { reads: [], starts: [], ai: [], readError: "Chrome 有多个窗口" };` });
  await page.goto(base);
  const input = page.getByRole("combobox");
  const button = name => page.getByRole("button", { name, exact: true });
  const url = "https://devops.aliyun.com/projex/project/demo/bug/T-12";
  const reopen = async times => {
    await page.waitForFunction(n => window.quickFixture.hidden === n, times);
    await page.evaluate(() => window.quickFixture.emit("quick-entry-focus"));
  };
  await input.fill(url);
  await button("读取云效缺陷").click();
  await page.getByRole("alert").filter({ hasText: "Chrome 有多个窗口" }).waitFor();
  await button("关闭快速输入").click();
  await reopen(1);
  assert.equal(await input.inputValue(), url);
  assert.equal(await page.getByRole("alert").count(), 0, "重开只保留原链接");
  assert.equal(await button("加入并授权本次联动").count(), 0);
  await page.evaluate(() => { window.quickFixture.bugs.readError = null; });
  await button("读取云效缺陷").click();
  await button("加入并授权本次联动").waitFor();
  await input.press("Escape");
  await reopen(2);
  assert.equal(await input.inputValue(), "", "预览成功后取消仍清空");
  assert.deepEqual(await page.evaluate(() => {
    const { bugs, calls } = window.quickFixture;
    return [bugs.reads.length, bugs.starts.length, bugs.ai.length, calls.length];
  }), [2, 0, 0, 0], "没有自动重试、联动、AI 或提交");
  await page.close();
  console.log("PASS: Chrome read failure retains only the link until the next successful preview");
}
async function checkYunxiaoBrowser(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 264 }, permissions: ["clipboard-write"] });
  page.setDefaultTimeout(6000);
  await page.clock.install({ time: new Date("2026-12-29T03:00:00Z") });
  await page.addInitScript({ content: `(${fixture.toString()})(); Object.defineProperty(navigator,'platform',{value:'MacIntel'});
    window.quickFixture.bugs = { reads: [], starts: [], ai: [], dates: true };` });
  await page.goto(base);
  const url = "https://devops.aliyun.com/projex/project/demo/bug/BMS-218";
  const input = page.getByRole("combobox", { name: "今天要做什么？" });
  const button = name => page.getByRole("button", { name, exact: true });
  const picker = page.getByRole("button", { name: /云效浏览器/ });
  const read = button("读取云效缺陷");
  const approve = button("加入并授权本次联动");
  const layout = async () => {
    const height = await page.evaluate(() => window.quickFixture.expands.at(-1).contentHeight);
    await page.setViewportSize({ width, height });
    assert.ok(await page.locator(".quick").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  };
  await input.fill(url);
  await picker.click();
  const dialog = page.getByRole("dialog", { name: "选择云效浏览器" });
  assert.ok(await dialog.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth));
  if (process.env.TODO_QUICK_SCREENSHOT) await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png", "-browsers-" + width + ".png")});
  await dialog.press("Escape");
  assert.equal(await page.evaluate(() => localStorage.getItem("todo.yunxiao.browser")), null);
  const expected = [];
  for (const [key, name] of [["edgeDev", "Microsoft Edge Dev"], ["edge", "Microsoft Edge"], ["brave", "Brave"], ["chromium", "Chromium"], ["chrome", "Google Chrome"]]) {
    await picker.click();
    await dialog.getByRole("button", { name, exact: true }).click();
    assert.equal(await approve.count(), 0, "换浏览器后不能使用旧授权");
    assert.equal(await page.evaluate(() => localStorage.getItem("todo.yunxiao.browser")?.split(":")[0]), key);
    assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.reads), expected);
    await page.clock.fastForward(900);
    await layout();
    if (key === "edgeDev") {
      await button("打开自动化设置").click();
      await page.getByText(/待办清单 → Microsoft Edge Dev/).waitFor();
      await layout();
      await page.clock.fastForward(900);
      await button("API").click();
      assert.equal(await picker.count(), 0);
      await read.click();
      expected.push({ url, via: "api" });
      await approve.waitFor();
      await page.clock.fastForward(900);
      await button("浏览器").click();
    }
    await button("检测权限").click();
    await page.getByText(name.replace("Google ", "") + " 菜单", { exact: false }).waitFor();
    await page.clock.fastForward(900);
    await read.click();
    expected.push({ url, via: "chrome", ...(key !== "chrome" && { browser: key }) });
    await approve.waitFor();
    await layout();
    await page.clock.fastForward(900);
  }
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.reads), expected);
  await picker.click();
  await button("Brave").click();
  await input.fill("https://private.example.org/entry?secret");
  await button("从 Chrome 读取").click();
  await page.clock.fastForward(900);
  await button("检测权限").click();
  assert.deepEqual(await page.evaluate(() => window.quickFixture.checkArgs), [
    { browser: "edgeDev" }, { browser: "edge" }, { browser: "brave" }, { browser: "chromium" }, {}, {},
  ], "默认 Chrome 和普通网页权限检测都省略 browser");
  await page.evaluate(async url => {
    localStorage.setItem("todo.yunxiao.browser", "constructor");
    await navigator.clipboard.writeText(url);
  }, url);
  await input.selectText();
  await input.press("ControlOrMeta+v");
  await page.getByText(/无法确认云效浏览器/).waitFor();
  assert.ok(await read.isDisabled());
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.reads), expected, "无效偏好不能静默使用 Chrome");
  assert.deepEqual(await page.evaluate(() => window.quickFixture.bugs.starts), []);
  await page.close();
  console.log("PASS: browser preference, scoped checks, API isolation and stale authorizations", width);
}
async function checkChromeBug(browser, width) {
  const page = await browser.newPage({viewport:{width,height:112},colorScheme:width===320?"dark":"light",timezoneId:"Asia/Shanghai"});
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date("2026-12-29T03:00:00Z"));
  await page.addInitScript({content:`(${fixture.toString()})(); Object.defineProperty(navigator,'platform',{value:'MacIntel'});
    window.quickFixture.bugs={reads:[],starts:[],ai:[],unconfigured:true,dates:true,status:'再次打开',hold:true};`});
  await page.goto(base);
  const input=page.getByRole("combobox");
  const button=name=>page.getByRole("button",{name,exact:true});
  const read=button("读取云效缺陷"),confirm=button("加入并授权本次联动");
  const url="https://devops.aliyun.com/projex/project/acme_1/bug/BMS-218";
  const checkLayout=async name=>{
    const height=await page.evaluate(()=>window.quickFixture.expands.at(-1)?.contentHeight);
    assert.ok(height>112 && height<=366);
    await page.setViewportSize({width,height});
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-chrome-"+name+"-"+width+".png")});
    assert.ok(await page.locator(".quick").evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight),name);
  };
  await input.fill(url);
  await read.waitFor();
  assert.equal(await button("Chrome").getAttribute("aria-pressed"),"true");
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.reads),[]);
  await checkLayout("initial");
  await input.evaluate(el=>el.setSelectionRange(2,8));
  await page.mouse.move(width/2,7);
  await page.mouse.down();
  await page.mouse.move(width/2+12,32,{steps:4});
  await page.mouse.up();
  assert.equal(await page.evaluate(()=>window.quickFixture.dragCount),1,"顶部拖动仅发起一次系统拖动");
  await page.locator(".entry-icon").click();
  assert.deepEqual(await input.evaluate(el=>[el.value,el===document.activeElement,el.selectionStart,el.selectionEnd]),[url,true,2,8]);
  await page.mouse.click(width/2,7,{button:"right"});
  await input.click();
  await button("Chrome").click();
  assert.equal(await page.evaluate(()=>window.quickFixture.dragCount),2,"图标可拖动，右键、输入框和按钮不拖动");
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.reads),[]);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.calls),[]);
  const check = button("检测权限");
  await page.evaluate(()=>{ window.quickFixture.holdCheck = true; });
  await check.click();
  await page.getByText(/正在检测自动化/).waitFor();
  assert.ok(await read.isDisabled());
  await input.press("Enter");
  await page.evaluate(()=>{
    const f = window.quickFixture;
    f.holdCheck = false;
    f.denied = true;
    f.finishCheck();
  });
  await page.getByRole("alert").filter({hasText:"隐私与安全性"}).waitFor();
  await checkLayout("denied");
  assert.equal(await page.evaluate(()=>window.quickFixture.settings ?? 0), 0);
  await button("打开自动化设置").click();
  await page.getByText(/返回后点「检测权限」/).waitFor();
  assert.equal(await page.evaluate(()=>window.quickFixture.settings), 1);
  await checkLayout("automation");
  await page.evaluate(()=>{ window.quickFixture.denied = false; });
  await check.click();
  await page.getByText(/系统自动化可用/).waitFor();
  await checkLayout("permission");
  assert.equal(await input.inputValue(),url);
  assert.deepEqual(await page.evaluate(()=>{
    const {checks, bugs, calls} = window.quickFixture;
    return [checks, bugs.reads.length, bugs.starts.length, bugs.ai.length, calls.length];
  }),[2,0,0,0,0], "单独检测不读取网页、不授权、不写入");
  await read.click({trial:true});
  await input.press("Enter");
  await page.waitForFunction(()=>!!window.quickFixture.bugs.release);
  assert.equal(await button("API").isDisabled(),true);
  await input.press("Enter");
  await page.evaluate(()=>{
    Object.defineProperty(document,"hasFocus",{value:()=>false,configurable:true});
    window.dispatchEvent(new Event("blur"));
    const bugs=window.quickFixture.bugs;
    bugs.hold=false;
    bugs.release();
  });
  await confirm.waitFor();
  await page.getByText("云效缺陷", { exact: true }).waitFor();
  await page.getByText(/实际工时 0 分钟/).waitFor();
  await confirm.click({trial:true});
  await checkLayout("preview");
  await confirm.evaluate(el=>el.click());
  await page.evaluate(()=>{
    delete document.hasFocus;
    window.dispatchEvent(new Event("focus"));
  });
  assert.equal(await confirm.isDisabled(),true);
  await input.press("Enter");
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.reads),[{url,via:"chrome"}]);

  await button("API").click();
  assert.equal(await confirm.count(),0);
  await read.click();
  await button("去配置云效连接").waitFor();
  await checkLayout("api");
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.reads.at(-1)),{url,via:"api"});
  await page.evaluate(()=>window.quickFixture.failHide=true);
  await button("去配置云效连接").click();
  await page.getByText(/未能切换窗口/).waitFor();
  await page.evaluate(()=>window.quickFixture.failHide=false);
  await button("Chrome").click();
  assert.equal(await page.getByText(/未能切换窗口|个人访问令牌/).count(),0);
  await page.evaluate(()=>{const b=window.quickFixture.bugs;b.hold=true;delete b.release;});
  await read.click();
  await page.waitForFunction(()=>!!window.quickFixture.bugs.release);
  await input.fill(url+"A");
  await page.evaluate(()=>{const b=window.quickFixture.bugs;b.hold=false;b.release();});
  await read.waitFor();
  assert.equal(await confirm.count(),0);
  await input.fill(url);
  await page.evaluate(()=>window.quickFixture.bugs.readError="请在 Chrome 登录云效");
  await read.click();
  await page.getByRole("alert").filter({hasText:"Chrome 登录"}).waitFor();
  assert.equal(await button("去配置云效连接").count(),0);
  await page.evaluate(()=>window.quickFixture.bugs.readError=null);
  const invalid=[{token:""},{token:"",blocked:" "},{via:"api"},{effortMinutes:-1},{blocked:"缺少权限"}];
  for(const override of invalid){
    await page.evaluate(value=>window.quickFixture.bugs.override=value,override);
    await read.click();
    await page.getByText(/信息不完整/).waitFor();
    assert.equal(await confirm.count(),0);
  }
  await page.evaluate(()=>window.quickFixture.bugs.override={token:"",blocked:"无法识别两个计划日期，请展开基础字段后重新读取",plannedStart:null});
  await read.click();
  await page.getByRole("alert").filter({hasText:"仅可预览。无法识别两个计划日期，请展开基础字段后重新读取"}).waitFor();
  await checkLayout("blocked");
  assert.equal(await page.getByText(/未设置/).count(),0);
  assert.equal(await confirm.count(),0);
  await page.evaluate(()=>window.quickFixture.bugs.override={effortMinutes:null});
  await read.click();
  await page.getByText("若完成时仍无工时合计，只更新日期和状态，不登记工时。").waitFor();
  assert.equal(await page.getByText(/登记在首次完成日/).count(),0);
  await confirm.click({trial:true});
  await checkLayout("unknown");
  await input.press("Enter");
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.starts),[]);
  const reads=await page.evaluate(()=>window.quickFixture.bugs.reads);
  assert.equal(reads.length,6+invalid.length);
  assert.deepEqual(reads.filter(it=>it.via!=="chrome"),[{url,via:"api"}]);
  await confirm.evaluate(node=>{node.click();node.click();});
  await page.waitForFunction(()=>window.quickFixture.hidden===2);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.starts.map(it=>it.token)),["b".repeat(32)]);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.ai),[]);
  await page.close();
  console.log("PASS: Chrome default, explicit API, focus, read-only results and authorization",width);
}
async function checkMissingConnection(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 266 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript({ content: `(${fixture.toString()})(); Object.defineProperty(navigator,'platform',{value:'Win32'}); window.quickFixture.bugs={
    unconfigured:true, status:"再次打开", reads:[], starts:[], ai:[]
  };` });
  await page.goto(base);
  const url = "https://devops.aliyun.com/projex/project/demo/bug/reopen";
  const title = page.getByRole("combobox");
  const read = page.getByRole("button",{name:"读取云效缺陷"});
  await title.fill(url);
  await read.click();
  await page.getByRole("alert").filter({hasText:"YUNXIAO_NOT_CONFIGURED"}).waitFor();
  await page.getByText(/链接将保留/).waitFor();
  assert.equal(await page.getByRole("button",{name:"Chrome"}).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.reads),[{url,via:"api"}]);
  assert.ok(await page.locator(".quick").evaluate(el => el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
  const connect = page.getByRole("button", { name: "去配置云效连接" });
  await connect.click({trial:true});
  await connect.evaluate(el=>{el.click();el.click();});
  await page.waitForFunction(()=>window.quickFixture.hidden===1);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.hideCalls),[{pendingReceipt:false,openConnections:true}]);
  await page.evaluate(()=>{
    window.dispatchEvent(new Event("blur"));
    window.quickFixture.bugs.unconfigured=false;
    window.quickFixture.emit("quick-entry-focus");
  });
  assert.equal(await title.inputValue(),url);
  await read.waitFor();
  assert.equal(await page.evaluate(()=>window.quickFixture.bugs.reads.length),1);
  await read.click();
  await page.getByText(/再次打开.*处理中.*勾选完成后.*已完成/).waitFor();
  assert.deepEqual(await page.evaluate(()=>{
    const {bugs,calls}=window.quickFixture;
    return [bugs.reads.length,bugs.starts.length,bugs.ai.length,calls.length];
  }),[2,0,0,0]);
  await page.close();
}
async function checkConnectionNavigation(browser) {
  const page=await browser.newPage({viewport:{width:360,height:460}});
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(30000);
  await page.addInitScript({content:`(${installDesktopFixture.toString()})();
    const f=window.todoFixture, api=window.__TAURI_INTERNALS__, invoke=api.invoke;
    Object.defineProperty(navigator,"platform",{value:"MacIntel"});
    f.prefs.display.mode="compact";
    f.menuRequested={type:"connections"};
    f.expansion=[];
    f.profiles=0;
    api.invoke=async(command,args)=>{
      if(command==="menu_intent" && args?.connectionsOnly && f.menuRequested?.type!=="connections")return null;
      if(command==="settings_window")f.expansion.push(args.expanded);
      if(command==="read_paste_worklog")return {enabled:false,revision:0};
      if(command==="integration_profile"){
        f.profiles++;
        return {organizationId:"",hasToken:false,hasWecom:false,hasWebhook:false,revision:"r"};
      }
      return invoke(command,args);
    };
  `});
  await page.goto(base);
  const org=page.getByLabel("云效中心版组织 ID");
  await page.getByRole("button", { name: /云效浏览器.*Google Chrome/ }).click();
  await page.getByRole("button", { name: "Microsoft Edge Dev", exact: true }).click();
  assert.ok(await page.getByRole("button", { name: "保存连接" }).isDisabled());
  assert.equal(await page.evaluate(() => localStorage.getItem("todo.yunxiao.browser")?.split(":")[0]), "edgeDev");
  await org.fill("keep-unsaved");
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.expansion),[true]);
  for(const nativeClose of [false,true]){
    if(nativeClose){
      await page.locator("dialog.actions-center").evaluate(dialog=>dialog.close());
      await page.getByRole("button",{name:"重新打开执行中心"}).waitFor();
    }
    await page.evaluate(()=>{window.todoFixture.menuRequested={type:"connections"};window.dispatchEvent(new Event("focus"));});
    await page.waitForFunction(()=>window.todoFixture.menuRequested===null);
    await org.waitFor();
    assert.equal(await org.inputValue(),"keep-unsaved");
    assert.equal(await page.evaluate(()=>window.todoFixture.profiles),1);
  }
  await org.fill("");
  await page.getByRole("button",{name:"关闭执行中心"}).click();
  await page.waitForFunction(()=>window.todoFixture.expansion.at(-1)===false);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.expansion),[true,false]);
  await page.close();
  console.log("PASS: Yunxiao connection handoff, retained drafts and no automatic retry");
}
async function checkBugLink(browser,width){
  const page=await browser.newPage({viewport:{width,height:width===320?340:310},colorScheme:width===320?"dark":"light",timezoneId:"Asia/Shanghai"});
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date("2026-12-29T03:00:00Z"));
  await page.addInitScript({content:"("+fixture.toString()+")(); Object.defineProperty(navigator,'platform',{value:'Win32'}); window.quickFixture.bugs={reads:[],starts:[],ai:[]};"});
  await page.goto(base);
  const input=page.getByRole("combobox");
  const button=name=>page.getByRole("button",{name,exact:true});
  const read=button("读取云效缺陷"),confirm=button("加入并授权本次联动"),plain=button("仅添加普通待办");
  const url="https://devops.aliyun.com/projex/project/acme_1/bug/BMS-218";
  const task=url.replace("/bug/","/task/");
  const starts=()=>page.evaluate(()=>window.quickFixture.bugs.starts);
  const reopen=()=>page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
  await input.waitFor();
  for(const invalid of [url+"/",url+"#fragment",url.replace("https:","http:"),url.replace(".com/",".com.evil/"),
    url.replace("acme_1","a".repeat(129)),url.replace("/bug/","/story/"),"跟进 "+url+"?query=private",
    task+"?query=private",task+"/",task.replace("/task/","/Task/"),task.replace("/task/","/task/../task/"),
    task.replace("BMS-218","a".repeat(129)),task.replace(".com/",".com:443/"),task.replace("devops","user@devops")]){
    await input.fill(invalid);
    assert.equal(await page.getByRole("button",{name:/读取云效/}).count(),0);
  }
  await page.waitForTimeout(950);
  await input.fill(url);
  await read.waitFor();
  await page.waitForTimeout(950);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs),{reads:[],starts:[],ai:[]});
  await page.evaluate(()=>window.quickFixture.bugs.hold=true);
  await input.press("Enter");
  await page.waitForFunction(()=>!!window.quickFixture.bugs.release);
  await input.fill(url+"A");
  await page.evaluate(()=>{const b=window.quickFixture.bugs;b.hold=false;b.release();});
  await input.fill(url);
  await read.waitFor();
  assert.equal(await confirm.count(),0);
  await page.evaluate(()=>window.quickFixture.bugs.malformed=true);
  await read.click();
  await page.getByText(/信息不完整/).waitFor();
  assert.equal(await confirm.count(),0);
  await page.evaluate(()=>window.quickFixture.bugs.malformed=false);
  await read.click({trial:true});
  // Probe the first render before a slow Playwright round-trip can outlast the guard.
  await page.evaluate(()=>{
    const observer=new MutationObserver(()=>{
      const node=document.querySelector(".bug button.primary");
      if(node?.textContent.trim()!=="加入并授权本次联动")return;
      observer.disconnect();
      window.quickFixture.lockedOnPreview=node.disabled;
      node.click();
    });
    observer.observe(document.querySelector(".bug"),{childList:true,subtree:true});
  });
  await input.press("Enter");
  await confirm.waitFor();
  assert.equal(await page.evaluate(()=>window.quickFixture.lockedOnPreview),true);
  await page.getByText(/计划开始时间.*未设置.*待办创建日 2026-12-29/).waitFor();
  assert.equal(await page.getByText(/被覆盖/).count(),0);
  await input.press("Enter");
  assert.deepEqual(await starts(),[]);
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await read.waitFor();
  assert.equal(await confirm.count(),0);
  await plain.click();
  await page.waitForFunction(()=>window.quickFixture.hidden===1);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.calls.map(c=>c.title)),[url]);
  assert.deepEqual(await starts(),[]);

  await reopen();
  await page.evaluate(()=>window.quickFixture.bugs.dates=true);
  await input.fill(url);
  await read.click();
  await confirm.click({trial:true});
  await page.getByText(/BMS-218.*登录页提交校验/).waitFor();
  await page.getByText(/待处理.*处理中.*勾选完成后.*已完成/).waitFor();
  await page.getByText("计划开始时间 2026-12-27（保留）",{exact:true}).waitFor();
  await page.getByText(/计划完成时间.*2027-01-05.*首次勾选完成日/).waitFor();
  assert.equal(await page.getByText(/覆盖/).count(),0);
  await page.getByText(/手动授权.*工时.*待办创建.*首次勾选完成.*包含夜间.*按分钟向上取整.*登记在首次完成日/).waitFor();
  assert.ok(await page.locator(".quick").evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
  if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-bug-"+width+".png")});
  await page.evaluate(()=>window.quickFixture.bugs.reject=true);
  await confirm.click();
  await page.getByText(/预览已失效/).waitFor();
  assert.equal(await confirm.count(),0);
  await read.click();
  await confirm.click({trial:true});
  assert.equal(await page.getByText(/预览已失效/).count(),0);
  await page.evaluate(()=>window.quickFixture.bugs.loseReply=true);
  await confirm.evaluate(node=>{node.click();node.click();});
  await button("重试原待办").waitFor();
  assert.equal((await starts()).length,2);
  await input.press("Escape");
  await page.waitForFunction(()=>window.quickFixture.hidden===2);
  await reopen();
  assert.equal(await read.count(),0);
  await button("重试原待办").click();
  await page.waitForFunction(()=>window.quickFixture.hidden===3);
  const [expired,original,retry]=await starts();
  assert.deepEqual(Object.keys(original).sort(),["day","id","operationId","token"]);
  assert.equal(original.day,"2026-12-29");
  assert.equal(original.token,"b".repeat(32));
  assert.notEqual(original.operationId,expired.operationId);
  assert.notEqual(original.operationId,original.id);
  assert.deepEqual(retry,original);
  assert.equal(await page.evaluate(()=>window.quickFixture.bugs.ai.length),0);
  assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),1);
  assert.ok(await page.evaluate(url=>window.quickFixture.bugs.reads.every(r=>r.url===url),url));
  await reopen();
  await input.fill(task);
  const readTask=button("读取云效任务");
  await readTask.waitFor();
  assert.equal(await read.count(),0);
  for(const override of [{startStatus:"待开始"},{doneStatus:"已关闭"},{status:"已完成"}]){
    await page.evaluate(value=>{window.quickFixture.bugs.override=value;},override);
    await readTask.click();
    await page.getByRole("alert").filter({hasText:"未能核对任务状态"}).waitFor();
    assert.equal(await confirm.count(),0);
  }
  await page.evaluate(()=>{window.quickFixture.bugs.override={status:"进行中",startStatus:"进行中",plannedStart:null};});
  await readTask.click();
  await page.getByText(/保持「进行中」.*首次勾选完成后.*已完成/).waitFor();
  await page.getByText(/计划开始时间.*未设置.*待办创建日 2026-12-29/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.reads.at(-1)),{url:task,via:"api"});
  await input.press("Enter");
  assert.deepEqual(await starts(),[expired,original,retry],"任务预览不能代替手动授权");
  await confirm.click();
  await page.waitForFunction(()=>window.quickFixture.hidden===4);
  assert.equal((await starts()).length,4);
  assert.deepEqual(await page.evaluate(()=>window.quickFixture.bugs.ai),[]);
  await page.close();
  console.log("PASS: explicit Yunxiao preview, authorization and receipt replay",width);
}
async function checkReminderOff(browser,width,scheme) {
  const page=await browser.newPage({viewport:{width,height:width===540?112:108},colorScheme:scheme,timezoneId:"Asia/Shanghai"});
  const input=page.getByRole("combobox",{name:"今天要做什么？"});
  const hint=page.getByText("到期提醒未开启",{exact:true});
  const setAppearance = (enabled,fail=false) => page.evaluate(({enabled,fail})=>{
    window.quickFixture.appearance.remindersEnabled=enabled;
    window.quickFixture.appearanceFail=fail;
    window.quickFixture.emit("quick-entry-appearance-changed");
  },{enabled,fail});
  const fit = async () => {
    await page.waitForFunction(()=>Number(window.quickFixture.expands.at(-1)?.contentHeight)>100);
    const height=await page.evaluate(()=>window.quickFixture.expands.at(-1).contentHeight);
    await page.setViewportSize({width,height});
    assert.equal(await hint.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return rect.top>=0 && rect.bottom<=innerHeight && rect.left>=0 && rect.right<=innerWidth;
    }),true);
    assert.equal(await page.locator(".quick").evaluate(el=>el.scrollHeight<=el.clientHeight&&el.scrollWidth<=el.clientWidth),true);
  };
  try {
    await page.clock.setFixedTime(new Date("2026-12-29T04:00:00Z"));
    await page.addInitScript(fixture);
    await page.goto(base);
    await input.waitFor();
    await page.waitForFunction(()=>document.querySelector(".quick")?.dataset.material==="liquidGlass");
    await setAppearance(false);
    await input.fill("明天15点核对材料");
    await hint.waitFor();
    await fit();
    await page.waitForFunction(()=>!document.querySelector(".quick .submit")?.disabled);
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-off-"+scheme+"-"+width+".png")});
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),0);

    // A failed appearance read and a stale prior false must not recreate a
    // disabled-status claim after a newer confirmed true read.
    await setAppearance(false,true);
    await page.waitForFunction(()=>document.querySelector(".quick")?.dataset.material==="opaque");
    await hint.waitFor({state:"detached"});
    await page.evaluate(()=>{
      const state=window.quickFixture;
      state.appearanceFail=false;
      state.appearanceDelay=180;
      state.appearance.remindersEnabled=false;
      state.emit("quick-entry-appearance-changed");
      state.appearanceDelay=0;
      state.appearance.remindersEnabled=true;
      state.emit("quick-entry-focus");
    });
    await page.waitForFunction(()=>document.querySelector(".quick")?.dataset.material==="liquidGlass");
    await sleep(220);
    assert.equal(await hint.count(),0);
    await setAppearance(false);
    await hint.waitFor();
    await input.dispatchEvent("compositionstart");
    await input.dispatchEvent("keydown",{key:"Enter",isComposing:true});
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),0);
    await input.dispatchEvent("compositionend");
    await page.getByRole("button",{name:"新建待办",exact:true}).click();
    await page.waitForFunction(()=>window.quickFixture.hidden===1);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks[0].dueTime),"15:00");
    assert.equal(await hint.count(),0);
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));

    await input.fill("手动设置任务");
    await page.getByRole("button",{name:"设置时间",exact:true}).click();
    await page.getByLabel("截止时间",{exact:true}).fill("16:30");
    await hint.waitFor();
    await fit();
    await page.getByRole("button",{name:"清除截止时间"}).click();
    await hint.waitFor({state:"detached"});
    await page.getByLabel("截止时间",{exact:true}).fill("16:30");
    await hint.waitFor();
    await page.evaluate(()=>window.quickFixture.failAfterCommit=true);
    await page.getByRole("button",{name:"新建待办",exact:true}).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await hint.count(),0,"不确定写入不应显示正常提示");
    await page.getByRole("button",{name:"重试原待办"}).click();
    await page.waitForFunction(()=>window.quickFixture.hidden===2);
    const state=await page.evaluate(()=>({tasks:window.quickFixture.tasks,calls:window.quickFixture.calls}));
    assert.equal(state.tasks.length,2);
    assert.equal(state.tasks[1].dueTime,"16:30");
    assert.deepEqual(state.calls.at(-1),state.calls.at(-2));
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));

    await input.fill("手动设置任务");
    await page.getByRole("option",{name:/手动设置任务/}).click();
    await hint.waitFor();
    await page.getByRole("checkbox",{name:"已完成"}).check();
    await hint.waitFor({state:"detached"});
    await page.getByRole("checkbox",{name:"已完成"}).uncheck();
    await hint.waitFor();
    await page.getByRole("button",{name:"返回搜索"}).click();
    await input.fill("明天交文件");
    await page.locator(".schedule .detected").waitFor();
    assert.equal(await hint.count(),0);
    await page.getByRole("button",{name:"关闭快速输入"}).click();
    console.log("PASS reminder-off quick entry",width,scheme);
  } finally {await page.close();}
}
try{
  for(let i=0;i<50;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await sleep(200);}
  browser=await chromium.launch({headless:true,ignoreDefaultArgs:["--hide-scrollbars"],...(process.env.TODO_CHROMIUM?{executablePath:process.env.TODO_CHROMIUM,args:["--no-sandbox"]}:{})});
  await checkChromePaste(browser);
  await checkTimeTitleBoundary(browser);
  await checkEarlyEnter(browser);
  for (const width of [540, 320]) {
    await checkQuickLink(browser, base, fixture, width);
    await checkWindowChoice(browser, base, fixture, width);
    await checkYunxiaoBrowser(browser, width);
  }
  await checkChromeFirstClick(browser);
  await checkChromeRetryDraft(browser);
  for(const width of [540,320])await checkChromeBug(browser,width);
  for(const width of [540,320])await checkMissingConnection(browser,width);
  await checkConnectionNavigation(browser);
  for(const width of [540,320])await checkBugLink(browser,width);
  for(const scheme of ["light","dark"])for(const width of [540,320])await checkReminderOff(browser,width,scheme);
  for(const scheme of ["light","dark"])for(const width of [540,320]){
    const page=await browser.newPage({viewport:{width,height:width===540?112:108},colorScheme:scheme,timezoneId:"Asia/Shanghai"});
    await page.clock.setFixedTime(new Date("2026-12-23T04:00:00Z"));
    await page.addInitScript(fixture);
    await page.goto(base);
    const input=page.getByRole("combobox",{name:"今天要做什么？"});
    await input.waitFor();
    await page.waitForFunction(()=>document.activeElement?.id==="quick-title");
    assert.equal(await page.locator(".todo").count(),0);
    const quick=page.locator(".quick");
    await quick.getAttribute("data-material").then(()=>page.waitForFunction(()=>document.querySelector(".quick")?.dataset.material==="liquidGlass"));
    assert.equal(await quick.evaluate(el=>getComputedStyle(el).colorScheme),scheme);
    const contrast=await page.evaluate(()=>{
      function srgb(color) {
        return color.match(/[\d.]+/g).map(Number);
      }
      const style=getComputedStyle(document.querySelector(".quick")),fg=srgb(style.color),muted=srgb(getComputedStyle(document.querySelector(".hint")).color),rgba=srgb(style.backgroundColor),alpha=rgba[3]??1;
      const backgrounds=[0,255].map(channel=>rgba.slice(0,3).map(v=>v*alpha+channel*(1-alpha)));
      return {alpha,fg,muted,backgrounds};
    });
    assert(contrast.alpha<1 && contrast.backgrounds.every(bg=>
      contrastRatio(contrast.fg,bg)>=4.5 && contrastRatio(contrast.muted,bg)>=4.5),JSON.stringify(contrast));
    await page.emulateMedia({contrast:"more"});
    assert.equal(await quick.evaluate(el=>getComputedStyle(el).backgroundColor.startsWith("rgb(")),true);
    await page.emulateMedia({contrast:"no-preference"});
    // A manual theme and surface update can be received while the window is
    // open. Focus also reads the current contract after a missed event.
    const other=scheme==="dark"?"light":"dark";
    await page.evaluate(theme=>{
      window.quickFixture.appearance={material:"mica",theme,surface:"opaque"};
      window.quickFixture.emit("quick-entry-appearance-changed");
    },other);
    await page.waitForFunction(theme=>document.querySelector(".quick")?.dataset.theme===theme,other);
    assert.equal(await quick.evaluate(el=>getComputedStyle(el).colorScheme),other);
    assert.equal(await quick.getAttribute("data-surface"),"opaque");
    await page.evaluate(()=>{window.quickFixture.appearanceFail=true;window.quickFixture.emit("quick-entry-focus");});
    await page.waitForFunction(()=>document.querySelector(".quick")?.dataset.material==="opaque");
    assert.equal(await quick.getAttribute("data-surface"),"opaque");
    // A late read must not restore stale settings over a newer focus read.
    await page.evaluate(()=>{
      window.quickFixture.appearanceFail=false;
      window.quickFixture.appearance={material:"vibrancy",theme:"dark",surface:"dense"};
      window.quickFixture.appearanceDelay=180;
      window.quickFixture.emit("quick-entry-appearance-changed");
      window.quickFixture.appearance={material:"liquidGlass",theme:"system",surface:"system"};
      window.quickFixture.appearanceDelay=0;
      window.quickFixture.emit("quick-entry-focus");
    });
    await page.waitForFunction(()=>document.querySelector(".quick")?.dataset.material==="liquidGlass");
    await page.waitForTimeout(220);
    assert.equal(await quick.getAttribute("data-theme"),"system");
    assert.equal(await quick.getAttribute("data-surface"),"system");
    await input.fill("写明天的计划");
    assert.ok(await page.getByRole("button",{name:"设置时间"}).isVisible());
    assert.equal(await quick.locator(".schedule").count(),0,"普通输入只显示一行");
    assert.equal(await quick.locator("button[type=submit]").count(),1);
    assert.ok(await quick.evaluate(el=>el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth));
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-"+scheme+"-"+width+".png")});
    await input.evaluate(node=>{node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));node.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true}));});
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),0);
    await input.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
    await input.press("Escape");
    await page.waitForFunction(()=>window.quickFixture.hidden===1);
    assert.equal(await input.inputValue(),"");
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.hideCalls),[{pendingReceipt:false}]);
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),0);
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await page.waitForFunction(()=>document.activeElement?.id==="quick-title");
    await input.fill("复盘用户输入");
    await page.getByRole("button",{name:"新建待办"}).waitFor();
    await page.waitForFunction(()=>!document.querySelector(".submit").disabled);
    // Keep the first submission pending until both key presses have arrived.
    await page.evaluate(()=>{window.quickFixture.failAfterCommit=true;window.quickFixture.holdNextSubmit=true;});
    await input.press("Enter");
    await page.waitForFunction(()=>!!window.quickFixture.releaseSubmit);
    await input.press("Enter");
    await page.evaluate(()=>window.quickFixture.releaseSubmit());
    await page.getByRole("alert").waitFor();
    const alert=page.getByRole("alert");
    assert.equal(await alert.evaluate(el=>{
      if(el.clientHeight<20 || el.scrollWidth>el.clientWidth || el.scrollHeight<=el.clientHeight)return false;
      el.scrollTop=el.scrollHeight;
      return el.scrollTop+el.clientHeight>=el.scrollHeight-1;
    }),true);
    assert(await page.getByRole("button",{name:"重试原待办"}).isVisible());
    if(process.env.TODO_QUICK_SCREENSHOT && width===320)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-"+scheme+"-error-"+width+".png")});
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),1);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),1);
    const request=await page.evaluate(()=>window.quickFixture.calls[0]);
    assert.equal(request.day,"2026-12-23");
    assert.deepEqual([request.title,request.dueDate,request.dueTime],["复盘用户输入","2026-12-23",null]);
    assert(await input.evaluate(el=>el.readOnly));
    await input.press("Escape");
    await page.waitForFunction(()=>window.quickFixture.hidden===2);
    assert.equal(await input.inputValue(),"复盘用户输入");
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.hideCalls.at(-1)),{pendingReceipt:true});
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await page.getByRole("button",{name:"重试原待办"}).click();
    await page.waitForFunction(()=>window.quickFixture.hidden===3);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),1);
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.calls[1]),request);
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.hideCalls.at(-1)),{pendingReceipt:false});
    assert.equal(await input.inputValue(),"");
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await input.fill("确认保存后关闭失败");
    await page.waitForFunction(()=>!document.querySelector(".submit").disabled);
    await page.evaluate(()=>{window.quickFixture.failHide=true;});
    await input.press("Enter");await page.getByRole("alert").waitFor();
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),2);
    assert.equal(await input.inputValue(),"");
    assert.equal(await page.getByRole("button",{name:"新建待办"}).isDisabled(),true);
    await page.evaluate(()=>{window.quickFixture.failHide=false; window.quickFixture.emit("quick-entry-close-requested");});
    await page.waitForFunction(()=>window.quickFixture.hidden===5);
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),3);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    // Existing rows are read-only until a separate editor is explicitly saved.
    await page.evaluate(()=>{
      const f=window.quickFixture;
      f.tasks.push({id:"similar",title:"复盘用户输入细节",dueDate:null,completed:true,createdOrder:9,priority:"high"});
      f.emit("quick-entry-focus");
      f.searchDelays["复盘"]=350;
    });
    await input.fill("复盘");
    await page.waitForFunction(()=>window.quickFixture.searchCalls.includes("复盘"));
    await input.fill("确认保存");
    await page.getByRole("option",{name:/确认保存/}).first().waitFor();
    await page.waitForTimeout(380);
    assert.equal(await page.getByRole("option",{name:/复盘用户输入细节/}).count(),0);
    await input.fill("复盘");
    await page.getByRole("option",{name:/复盘用户输入细节/}).waitFor();
    const fitQuickWindow = async () => {
      const request=await page.evaluate(()=>window.quickFixture.expands.at(-1));
      assert.equal(request.expanded,true);
      assert.ok(request.contentHeight>112 && request.contentHeight<366);
      await page.setViewportSize({width,height:request.contentHeight});
      assert.ok(await quick.evaluate(node=>node.clientHeight>=node.scrollHeight && node.clientWidth>=node.scrollWidth));
      return request.contentHeight;
    };
    const resultsHeight=await fitQuickWindow();
    const results=page.getByRole("listbox");
    const firstOption=results.getByRole("option").first();
    const activeOption=results.getByRole("option",{selected:true});
    async function checkSelection(name,action) {
      assert.equal(await activeOption.count(),1);
      assert.match(await activeOption.innerText(),name);
      assert.equal(await input.getAttribute("aria-activedescendant"),await activeOption.getAttribute("id"));
      assert.ok(await page.getByRole("button",{name:action,exact:true}).isVisible());
      assert.ok(await activeOption.evaluate(option=>{
        const box=option.getBoundingClientRect(),list=option.parentElement.getBoundingClientRect();
        return box.top>=list.top-1 && box.bottom<=list.bottom+1;
      }),"键盘选中项应滚入可见区域");
      const colors=await activeOption.evaluate(option=>{
        const style=getComputedStyle(option);
        return {
          background:style.backgroundColor,
          border:style.borderTopColor,
          labels:Array.from(option.querySelectorAll("span:not(.indicator)"),el=>{
            const label=getComputedStyle(el);
            return [label.color,el.matches(".result-state") ? label.backgroundColor : style.backgroundColor];
          }),
        };
      });
      assert.match(colors.background,/^rgb\(/,"选中项需要不透明底色");
      const rgb=color=>color.match(/[\d.]+/g).map(Number);
      assert.match(colors.border,/^rgb\(/,"选中行需要可见的描边");
      assert.notEqual(colors.border,colors.background);
      assert.ok(colors.labels.every(([color,background])=>contrastRatio(rgb(color),rgb(background))>=4.5),
        "选中行的标题、状态和日期应清晰可读");
      return colors.background;
    }
    assert.ok(await results.evaluate(el=>el.scrollHeight===el.clientHeight && el.scrollWidth===el.clientWidth));
    const row=await firstOption.boundingBox();
    await page.setViewportSize({width,height:resultsHeight-32});
    assert.ok(await results.evaluate(el=>el.scrollHeight>el.clientHeight &&
      el.getBoundingClientRect().right-el.firstElementChild.getBoundingClientRect().right>=12));
    assert.equal((await firstOption.boundingBox()).width,row.width);
    await page.mouse.move(1,1);
    assert.equal(await firstOption.evaluate(el=>getComputedStyle(el).backgroundColor),"rgba(0, 0, 0, 0)");
    await firstOption.hover();
    const highlight=await checkSelection(/复盘用户输入/,"编辑待办");
    const hover=await firstOption.evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.notEqual(hover,"rgba(0, 0, 0, 0)");
    assert.notEqual(hover,highlight);
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-hover-"+scheme+"-"+width+".png")});
    await input.press("ArrowUp");
    assert.equal(await checkSelection(/新建/,"新建待办"),highlight);
    await input.press("ArrowUp");
    assert.equal(await checkSelection(/复盘用户输入细节/,"编辑待办"),highlight);
    await input.press("ArrowDown");
    assert.equal(await checkSelection(/新建/,"新建待办"),highlight);
    await input.press("ArrowDown");
    assert.equal(await checkSelection(/复盘用户输入/,"编辑待办"),highlight);
    assert.equal(await input.evaluate(el=>document.activeElement===el),true);
    await page.mouse.move(1,1);
    await page.setViewportSize({width,height:resultsHeight});
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-results-"+scheme+"-"+width+".png")});
    const before=await page.evaluate(()=>window.quickFixture.tasks.length);
    assert((await page.getByRole("option",{name:/已完成.*无日期/}).count())>=1);
    await input.press("ArrowDown");
    await input.press("Enter");
    await page.getByRole("button",{name:"保存修改"}).waitFor();
    const editorHeight=await fitQuickWindow();
    assert.ok(editorHeight<resultsHeight);
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-edit-"+scheme+"-"+width+".png")});
    await page.locator(".editor-title .entry-icon").click();
    assert.equal(await page.evaluate(()=>window.quickFixture.dragCount),1,"编辑图标也可拖动，之前的输入或提交操作不会拖动");
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    assert.equal(await page.getByRole("textbox",{name:"标题"}).evaluate(node=>node.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",repeat:true,bubbles:true,cancelable:true}))),false);
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    await page.getByRole("textbox",{name:"标题"}).fill("改了但取消");
    await page.keyboard.press("Escape");
    await page.getByRole("option",{name:/复盘用户输入细节/}).waitFor();
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    await page.getByRole("option",{name:/复盘用户输入细节/}).click();
    const editDate=page.locator('input[type="date"]');
    const editTime=page.getByLabel("截止时间",{exact:true});
    assert.ok(await editTime.isDisabled(),"无日期不能设置时间");
    assert.equal(await editDate.getAttribute("min"),"0001-01-01");
    assert.equal(await editDate.getAttribute("max"),"9999-12-31");
    // Chromium date controls accept five-digit years even with rangeOverflow.
    // Exercise the actual field and its input events, not a mocked validity.
    await editDate.fill("10000-01-01");
    assert.equal(await editDate.inputValue(),"10000-01-01");
    assert.equal(await editDate.evaluate(el=>el.validity.rangeOverflow),true);
    await page.getByRole("button",{name:"保存修改"}).click();
    assert.match(await page.getByRole("alert").innerText(),/截止日期无效/);
    assert.ok(await fitQuickWindow()>editorHeight);
    assert.equal(await editDate.getAttribute("aria-invalid"),"true");
    assert.equal(await editDate.isEnabled(),true);
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    assert.equal(await page.getByRole("textbox",{name:"标题"}).evaluate(el=>el.readOnly),false);
    assert.equal(await page.getByRole("button",{name:"重试原操作"}).count(),0);
    await page.getByRole("button",{name:"返回搜索"}).click();
    await page.getByRole("option",{name:/复盘用户输入细节/}).click();
    assert.equal(await editDate.inputValue(),"");
    await editDate.fill("10000-01-01");
    await page.getByRole("button",{name:"保存修改"}).click();
    assert.match(await page.getByRole("alert").innerText(),/截止日期无效/);
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    await page.getByRole("textbox",{name:"标题"}).fill("修改待办");
    await editDate.fill("2026-12-25");
    assert.equal(await editDate.evaluate(el=>el.validity.valid),true);
    const saveEdit=page.getByRole("button",{name:"保存修改"});
    await editTime.press("ArrowUp");
    assert.ok(await editTime.evaluate(el=>el.validity.badInput && !el.value));
    await saveEdit.click();
    assert.match(await alert.innerText(),/截止时间无效/);
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    assert.ok(await editTime.isEditable());
    await page.getByRole("button",{name:"清除截止时间"}).click();
    assert.ok(await editTime.evaluate(el=>el.validity.valid && !el.value));
    await editTime.fill("09:30:05");
    assert.ok(await editTime.evaluate(el=>el.validity.stepMismatch));
    await saveEdit.click();
    assert.match(await alert.innerText(),/截止时间无效/);
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0);
    await editTime.fill("10:00");
    await fitQuickWindow();
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-time-"+scheme+"-"+width+".png")});
    const completed=page.getByRole("checkbox",{name:"已完成"});
    assert.equal(await completed.isChecked(),true,"编辑应保留原完成状态");
    assert.equal(await completed.isVisible(),true,"完成控件必须真实可见");
    const completedBounds=await completed.boundingBox();
    assert(completedBounds && completedBounds.width>=24 && completedBounds.height>=24,
      "完成控件不能被 flex 压缩为零尺寸");
    await completed.uncheck(); // Native checkbox, real pointer action. No force.
    assert.equal(await completed.isChecked(),false);
    await completed.focus();
    await page.keyboard.press("Space");
    assert.equal(await completed.isChecked(),true,"键盘也可恢复完成状态");
    // The surrounding label should provide a larger pointer target.
    await page.locator("label.completion").click();
    assert.equal(await completed.isChecked(),false);
    assert.equal(await page.evaluate(()=>window.quickFixture.editCalls.length),0,
      "完成状态变更在明确保存前没有写入");
    await page.evaluate(()=>{window.quickFixture.failAfterCommit=true;});
    await page.getByRole("button",{name:"保存修改"}).click();
    await page.getByRole("alert").waitFor();
    const editRequest=await page.evaluate(()=>window.quickFixture.editCalls[0]);
    assert.equal(editRequest.dueTime,"10:00");
    assert.ok(await editTime.isDisabled());
    assert.ok(await page.getByRole("button",{name:"清除截止时间"}).isDisabled());
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>window.quickFixture.hideCalls.at(-1)?.pendingReceipt===true);
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await page.getByRole("button",{name:"重试原操作"}).click();
    await page.waitForFunction(()=>window.quickFixture.hideCalls.at(-1)?.pendingReceipt===false);
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.editCalls[1]),editRequest);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),before);
    assert.deepEqual(await page.evaluate(()=>{const t=window.quickFixture.tasks.find(t=>t.id==="similar");return [t.title,t.dueDate,t.dueTime,t.completed,t.priority];}),["修改待办","2026-12-25","10:00",false,"high"]);
    await input.fill("修改待办");
    const timedMatch=page.getByRole("option",{name:/修改待办.*10:00/});
    await timedMatch.waitFor();
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-timed-match-"+scheme+"-"+width+".png")});
    await timedMatch.click();
    assert.equal(await editTime.inputValue(),"10:00");
    await page.getByRole("textbox",{name:"标题"}).fill("会冲突");
    await page.evaluate(()=>{window.quickFixture.tasks.find(t=>t.id==="similar").title="修改待办－主窗变更";});
    await page.getByRole("button",{name:"保存修改"}).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("button",{name:"保存修改"}).isDisabled(),true);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.find(t=>t.id==="similar").title),"修改待办－主窗变更");
    await page.getByRole("button",{name:"返回搜索"}).click();
    await page.getByRole("option",{name:/修改待办－主窗变更/}).waitFor();
    await page.getByRole("option",{name:/新建/}).click();
    await page.waitForFunction(n=>window.quickFixture.tasks.length===n+1,before);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    // Closing the native window must clear an obsolete conflict along with the editor.
    await page.evaluate(()=>window.quickFixture.tasks.push({
      id:"close-conflict",title:"关闭冲突检查",dueDate:null,completed:false,createdOrder:11,priority:"normal"
    }));
    await input.fill("关闭冲突检查");
    await page.getByRole("option",{name:/关闭冲突检查/}).click();
    await page.getByRole("textbox",{name:"标题"}).fill("冲突后关闭");
    await page.evaluate(()=>{
      const state=window.quickFixture;
      state.tasks=state.tasks.filter(task=>task.id!=="close-conflict");
    });
    await saveEdit.click();
    await alert.waitFor();
    assert.ok(await saveEdit.isDisabled());
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-close-requested"));
    await input.waitFor();
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await input.fill("新任务手动设置时间");
    await page.getByRole("button",{name:"设置时间"}).click();
    assert.ok(await editDate.isEditable(),"冲突关闭后应允许设置新任务日期");
    await editDate.fill("2026-12-26");
    assert.ok(await editTime.isEditable(),"冲突关闭后应允许设置新任务时间");
    await input.press("Escape");
    await page.waitForFunction(()=>document.querySelector("#quick-title").value==="");
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    // All inclusive limits and clearing the optional date really save.
    await page.evaluate(()=>{window.quickFixture.tasks.push({id:"date-edge",title:"日期边界验证",dueDate:null,completed:false,createdOrder:10,priority:"normal"});});
    for(const [boundary,expectedTime] of [["0001-01-01","00:00"],["9999-12-31","23:59"],["",null]]){
      await input.fill("日期边界验证");
      await page.getByRole("option",{name:/日期边界验证/}).first().click();
      await editDate.fill(boundary);
      if(boundary==="0001-01-01"){
        await editTime.fill("00:00");
        await page.evaluate(()=>{window.quickFixture.rejectNextEditDate=true;});
        await page.getByRole("button",{name:"保存修改"}).click();
        assert.match(await page.getByRole("alert").innerText(),/截止日期无效/);
        assert.equal(await editDate.isEnabled(),true);
        assert.equal(await page.getByRole("button",{name:"重试原操作"}).count(),0);
        const rejected=await page.evaluate(()=>window.quickFixture.editCalls.at(-1));
        assert.equal(await page.evaluate(id=>window.quickFixture.receipts.has(id),rejected.operationId),false);
      }else if(boundary==="9999-12-31"){
        assert.equal(await editTime.inputValue(),"00:00");
        await page.getByRole("button",{name:"清除截止时间"}).click();
        assert.equal(await editDate.inputValue(),boundary);
        assert.equal(await editTime.inputValue(),"");
        await editTime.fill("23:58");
        await page.evaluate(()=>{window.quickFixture.rejectNextEditTime=true;});
        await saveEdit.click();
        assert.match(await alert.innerText(),/截止时间无效/);
        assert.ok(await editTime.isEditable());
        assert.ok(await page.getByRole("button",{name:"返回搜索"}).isEnabled());
        assert.equal(await page.getByRole("button",{name:"重试原操作"}).count(),0);
        assert.equal(await page.evaluate(()=>window.quickFixture.tasks.find(t=>t.id==="date-edge").dueTime),"00:00");
        await editTime.fill("23:59");
      }else{
        assert.equal(await editTime.inputValue(),"");
        assert.ok(await editTime.isDisabled());
      }
      assert.equal(await editDate.inputValue(),boundary);
      assert.equal(await editDate.evaluate(el=>el.validity.valid),true);
      await page.getByRole("button",{name:"保存修改"}).click();
      await input.waitFor();
      assert.equal(await page.evaluate(()=>window.quickFixture.tasks.find(t=>t.id==="date-edge").dueDate),boundary||null);
      assert.equal(await page.evaluate(()=>window.quickFixture.tasks.find(t=>t.id==="date-edge").dueTime),expectedTime);
    }
    // A concurrent change to the time alone invalidates the full expected snapshot.
    await input.fill("修改待办");
    await page.getByRole("option",{name:/修改待办－主窗变更.*10:00/}).click();
    await page.getByRole("button",{name:"清除截止时间"}).click();
    await page.evaluate(()=>{window.quickFixture.tasks.find(t=>t.id==="similar").dueTime="10:15";});
    await saveEdit.click();
    assert.match(await alert.innerText(),/其他窗口修改/);
    await page.getByRole("button",{name:"返回搜索"}).click();
    await page.getByRole("option",{name:/修改待办－主窗变更.*10:15/}).click();
    await page.getByRole("button",{name:"清除截止时间"}).click();
    await saveEdit.click();
    await input.waitFor();
    assert.deepEqual(await page.evaluate(()=>{
      const task=window.quickFixture.tasks.find(t=>t.id==="similar");
      return [task.dueDate,task.dueTime];
    }),["2026-12-25",null]);
    const create = async (expected) => {
      const count = await page.evaluate(()=>window.quickFixture.tasks.length);
      await page.getByRole("button",{name:"新建待办",exact:true}).click();
      await page.waitForFunction(n=>window.quickFixture.tasks.length===n+1,count);
      assert.deepEqual(await page.evaluate(()=>{
        const {title,dueDate,dueTime}=window.quickFixture.tasks.at(-1);
        return [title,dueDate,dueTime];
      }),expected);
      await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    };
    await input.fill("明天 9点半 喝水");
    await page.getByRole("button",{name:"明天 09:30"}).waitFor();
    assert.equal(await quick.locator(".preview-title").innerText(),"喝水");
    assert.equal(await page.getByRole("button",{name:"设置时间"}).count(),0,"识别结果本身可点击调整时间");
    await page.setViewportSize({width,height:width===320?112:134});
    assert.ok(await quick.evaluate(node=>node.clientHeight>=node.scrollHeight && node.clientWidth>=node.scrollWidth));
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-auto-"+scheme+"-"+width+".png")});
    await create(["喝水","2026-12-24","09:30"]);
    await input.fill("明天 9:30开会");
    await page.getByRole("button",{name:"保留原文"}).click();
    await create(["明天 9:30开会","2026-12-23",null]);
    await input.fill("整理资料");
    await page.getByRole("button",{name:"设置时间"}).click();
    await fitQuickWindow();
    assert.equal(await editDate.inputValue(),"2026-12-23");
    await editDate.fill("2026-12-26"); await editTime.fill("18:20");
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-manual-"+scheme+"-"+width+".png")});
    await create(["整理资料","2026-12-26","18:20"]);
    await input.fill("后天晚上8点整理");
    await page.locator(".schedule .detected").click();
    assert.equal(await editTime.inputValue(),"20:00");
    await editTime.fill("21:20");
    await create(["整理","2026-12-25","21:20"]);
    await page.evaluate(()=>{
      window.quickFixture.appearance.remindersEnabled=false;
      window.quickFixture.emit("quick-entry-focus");
    });
    const suggestion = page.getByRole("button",{name:"提前15分钟提醒",exact:true});
    // The preview and the search results each request their own window size.
    // Keep the result from arriving between reading the height and applying it.
    async function fitReminderPreview(text, preview) {
      await page.evaluate(()=>{window.quickFixture.holdNextSearch=true;});
      await input.fill(text);
      await preview.waitFor();
      await page.waitForFunction(()=>typeof window.quickFixture.finishSearch==="function");
      const height=await fitQuickWindow();
      await page.evaluate(()=>window.quickFixture.finishSearch(false));
      await results.waitFor();
      await page.waitForFunction(h=>window.quickFixture.expands.at(-1).contentHeight>h,height);
      return height;
    }
    const previewHeight=await fitReminderPreview("今天下午三点开会",suggestion);
    assert.ok(await fitQuickWindow()>previewHeight,"显示候选后按新高度检查提醒和结果");
    assert.equal(await suggestion.getAttribute("aria-pressed"),"false");
    await create(["开会","2026-12-23","15:00"]);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.at(-1).schedule),undefined,"未选择的建议不能写入");

    await input.fill("今天下午三点开会");
    await suggestion.press("Enter");
    assert.equal(await suggestion.getAttribute("aria-pressed"),"true");
    assert.match(await suggestion.innerText(),/14:45 提醒（已关闭）/);
    assert.ok(await input.evaluate(el=>document.activeElement===el));
    await suggestion.click();
    assert.equal(await suggestion.getAttribute("aria-pressed"),"false");
    await suggestion.click();
    await input.fill("今天下午四点开会");
    assert.equal(await suggestion.getAttribute("aria-pressed"),"false","更改时间需重新选择");
    await suggestion.click();
    await input.fill("今天下午四点开会讨论");
    assert.equal(await suggestion.getAttribute("aria-pressed"),"false","更改标题需重新选择");
    await suggestion.click();
    await page.locator(".schedule .detected").click();
    await editTime.fill("16:30");
    assert.equal(await suggestion.count(),0);
    await create(["开会讨论","2026-12-23","16:30"]);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.at(-1).schedule),undefined,"手选时间不继承建议");
    await input.fill("明天上午九点出发");
    const travelReminder = page.getByRole("button",{name:"提前30分钟提醒",exact:true});
    await travelReminder.click();
    assert.equal(await travelReminder.getAttribute("aria-pressed"),"true");
    await fitQuickWindow();
    await create(["出发","2026-12-24","09:00"]);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.at(-1).schedule.remindBefore),30);

    await fitReminderPreview("今天12:15开会，提前30分钟提醒",page.getByText("11:45 提醒已过（已关闭）"));
    await create(["开会","2026-12-23","12:15"]);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.at(-1).schedule.remindBefore),30);
    await fitReminderPreview("今天下午三点开会，提前15分钟提醒",page.getByText("14:45 提醒（已关闭）"));
    assert.equal(await suggestion.count(),0,"原文已指定提前量时不重复建议");
    await page.setViewportSize({width,height:366});
    assert.ok(await quick.evaluate(node=>node.clientWidth>=node.scrollWidth));
    await page.evaluate(()=>{
      window.quickFixture.appearance.remindersEnabled=true;
      window.quickFixture.emit("quick-entry-focus");
    });
    await page.getByText("14:45 提醒",{exact:true}).waitFor();
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-lead-"+scheme+"-"+width+".png")});
    await create(["开会","2026-12-23","15:00"]);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.at(-1).schedule.remindBefore),15);
    await input.fill("下周一上午九点半 核对进度");
    await create(["核对进度","2026-12-28","09:30"]);
    await input.fill("明天交周报");
    await create(["交周报","2026-12-24",null]);
    await input.fill("半小时后回电话");
    await create(["回电话","2026-12-23","12:30"]);

    const paste = text => input.evaluate((el, value)=>{
      const data = new DataTransfer();
      data.setData("text/plain", value);
      return el.dispatchEvent(new ClipboardEvent("paste", {clipboardData:data,bubbles:true,cancelable:true}));
    },text);
    const preview = page.getByRole("dialog",{name:"批量添加"});
    const batch = "明天下午三点前交周报，提前15分钟提醒\r\n\r\n半小时后回电话\n整理草稿";
    const beforeBatch=await page.evaluate(()=>window.quickFixture.tasks.length);
    await input.fill("未提交的原文");
    assert.equal(await paste(batch),false);
    await preview.waitFor();
    await page.waitForFunction(()=>window.quickFixture.expands.at(-1)?.contentHeight===366);
    await page.setViewportSize({width,height:366});
    assert.equal(await preview.getByLabel("第 1 项标题").inputValue(),"交周报");
    const summaries = preview.locator("button.summary");
    const firstSummary = summaries.first();
    const secondSummary = summaries.nth(1);
    const list = preview.locator(".batch-list");
    assert.equal(await summaries.count(),3);
    assert.equal(await preview.locator("input[type=date]").count(),0);
    assert.match(await firstSummary.innerText(),/明天 15:00/);
    assert.match(await firstSummary.innerText(),/15 分钟/);
    assert.match(await secondSummary.innerText(),/今天 12:30/);
    assert.ok(await list.evaluate(el=>el.scrollHeight<=el.clientHeight),"三行摘要应无需滚动");
    assert.ok(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth && el.querySelector(".batch-list").scrollWidth<=el.querySelector(".batch-list").clientWidth));
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-batch-"+scheme+"-"+width+".png")});
    const beforeDrag=await page.evaluate(()=>window.quickFixture.dragCount);
    await preview.getByRole("heading",{name:"批量添加"}).click();
    await page.mouse.click(width/2,4);
    assert.equal(await page.evaluate(()=>window.quickFixture.dragCount),beforeDrag+2,"批量弹窗标题和窗口上沿可以拖动");
    await page.mouse.click(width/2,362);
    await preview.getByLabel("第 1 项标题").click();
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),beforeBatch);
    await firstSummary.press("Enter");
    assert.equal(await firstSummary.getAttribute("aria-expanded"),"true");
    assert.equal(await preview.getByLabel("第 1 项提前分钟").inputValue(),"15");
    const firstDate = preview.getByLabel("第 1 项日期");
    const firstTime = preview.getByLabel("第 1 项时间");
    await firstDate.fill("2026-12-25");
    await firstTime.fill("16:30");
    await firstSummary.click();
    assert.equal(await firstSummary.getAttribute("aria-expanded"),"false");
    assert.equal(await page.evaluate(()=>window.quickFixture.dragCount),beforeDrag+2,"底部遮罩、标题输入和时间按钮不拖动");
    assert.match(await firstSummary.innerText(),/12月25日 16:30/);
    await firstSummary.click();
    assert.equal(await firstTime.inputValue(),"16:30");
    assert.equal(await preview.getByLabel("第 1 项提前分钟").inputValue(),"15");
    await firstDate.fill("");
    assert.ok(await firstTime.isDisabled());
    assert.equal(await firstTime.inputValue(),"");
    assert.equal(await preview.getByLabel("第 1 项提前分钟").count(),0);
    await preview.getByRole("button",{name:"保留原文"}).click();
    assert.equal(await preview.getByLabel("第 1 项标题").inputValue(),batch.split("\r")[0]);
    assert.match(await firstSummary.innerText(),/今天/);
    await secondSummary.click();
    assert.equal(await preview.getByLabel("第 2 项时间").inputValue(),"12:30");
    assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.keyboard.press("Escape");
    await preview.waitFor({state:"hidden"});
    assert.equal(await input.inputValue(),"未提交的原文");
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),beforeBatch);
    await paste(Array(51).fill("检查申请").join("\n"));
    await preview.getByText(/最多添加 50 项/).waitFor();
    assert.equal(await preview.getByRole("button",{name:/确认添加/}).count(),0);
    await preview.getByRole("button",{name:"取消"}).click();
    await paste(batch);
    await preview.getByLabel("移除第 3 项").click();
    await preview.getByLabel("第 2 项标题").fill("");
    const confirmBatch = preview.getByRole("button",{name:"确认添加 2 项"});
    assert.ok(await confirmBatch.isDisabled());
    await preview.getByLabel("第 2 项标题").fill("给家里回电话");
    await firstSummary.click();
    await preview.getByLabel("第 1 项提前分钟").fill("10081");
    assert.ok(await confirmBatch.isDisabled());
    await preview.getByLabel("第 1 项提前分钟").fill("20");
    await firstSummary.click();
    assert.match(await firstSummary.innerText(),/20 分钟/);
    await page.evaluate(()=>window.quickFixture.rejectBatch=true);
    await confirmBatch.click();
    await preview.getByText("本次没有保存").waitFor();
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),beforeBatch);
    assert.equal(await preview.getByLabel("第 2 项标题").inputValue(),"给家里回电话");
    await page.evaluate(()=>window.quickFixture.failAfterCommit=true);
    await confirmBatch.click();
    await page.getByRole("button",{name:"重试原待办"}).waitFor();
    const firstBatch = await page.evaluate(()=>window.quickFixture.calls.at(-1));
    assert.deepEqual(firstBatch.items.map(({title,dueDate,dueTime,schedule})=>[title,dueDate,dueTime,schedule?.remindBefore]),
      [["交周报","2026-12-24","15:00",20],["给家里回电话","2026-12-23","12:30",undefined]]);
    assert.equal(new Set(firstBatch.items.map(item=>item.id)).size,2);
    await page.getByRole("button",{name:"重试原待办"}).click();
    await page.waitForFunction(()=>!document.querySelector(".retry"));
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.calls.at(-1)),firstBatch);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),beforeBatch+2);
    assert.equal(await input.inputValue(),"未提交的原文");
    await input.fill("");
    await paste("今日安排\n明天再做");
    await preview.getByRole("button",{name:"确认添加 2 项"}).click();
    await preview.waitFor({state:"hidden"});
    assert.equal(await input.inputValue(),"");
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),beforeBatch+4);
    await page.close();
    console.log("Quick-entry "+scheme+" "+width+"px PASS: theme, contrast, IME, search, editing, date/time, lead preview, batch correction, draft preservation and exact retry.");
  }
  for(const colorScheme of ["light","dark"])for(const width of [320,540]){
    const page=await browser.newPage({viewport:{width,height:width===540?112:108},timezoneId:"Asia/Shanghai",colorScheme});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",route=>route.request().url().startsWith("http://127.0.0.1:")?route.continue():route.abort());
    await page.clock.setFixedTime(new Date("2026-12-31T15:58:00Z"));
    await page.addInitScript(fixture);
    await page.goto(base);
    await verifyBatchList(page,"quick");
    assert.deepEqual(errors,[]);
    await page.close();
  }
}finally{await browser?.close();server.kill();}
