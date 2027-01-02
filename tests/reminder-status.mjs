import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { installDesktopFixture } from "./desktop-fixture.mjs";

const port = Number(process.env.TODO_STATUS_TEST_PORT || 1445);
const base = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { stdio: "inherit" });
const seed = [
  {id:"timed",title:"已存定时任务",dueDate:"2026-12-30",dueTime:"14:00",completed:false,createdOrder:1,priority:"normal"},
  {id:"date-only",title:"纯日期事项",dueDate:"2026-12-30",dueTime:null,completed:false,createdOrder:2,priority:"normal"},
  {id:"finished",title:"已完成定时任务",dueDate:"2026-12-30",dueTime:"16:00",completed:true,createdOrder:3,priority:"normal"},
  {id:"planned",title:"另有计划的定时任务",dueDate:"2026-12-30",dueTime:"17:00",completed:false,createdOrder:4,priority:"normal",schedule:{planDate:"2026-12-29"}}
];

function installReminderReads() {
  const state = window.todoFixture;
  const original = window.__TAURI_INTERNALS__.invoke;
  state.reminderWrites = [];
  state.reminderReads = 0;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "set_reminders") state.reminderWrites.push(args.enabled);
    if (command === "read_reminders") state.reminderReads++;
    if (command === "read_reminders" && state.nextReminderRead) {
      const mode = state.nextReminderRead;
      state.nextReminderRead = null;
      if (mode === "fail") throw Error("模拟提醒开关读取失败");
      return new Promise((resolve, reject) => {
        state.finishReminderRead = value => {
          delete state.finishReminderRead;
          if (value === null) reject(Error("模拟提醒开关读取失败"));
          else resolve(value);
        };
      });
    }
    return original(command,args);
  };
}

async function check(browser, width, colorScheme) {
  const page = await browser.newPage({viewport:{width,height:640},colorScheme,timezoneId:"Asia/Shanghai"});
  const input = page.getByRole("textbox",{name:"添加待办",exact:true});
  const button = name => page.getByRole("button",{name,exact:true});
  const row = id => page.locator('[data-task-id="'+id+'"]');
  const summary = id => row(id).locator(".schedule-summary");
  const notice = page.locator(".banner.notice");
  const offer = button("开启全部提醒");
  const writes = () => page.evaluate(()=>window.todoFixture.calls.length);
  const isEnabled = () => page.evaluate(()=>window.todoFixture.reminders);
  const waitSave = () => page.waitForFunction(()=>document.querySelector(".new-task input")?.value === "" && !document.querySelector(".new-task input")?.disabled);
  const setState = enabled => page.evaluate(enabled => {
    window.todoFixture.reminders = enabled;
    window.todoFixture.quickRevision++;
  }, enabled);
  const create = async title => {
    await input.fill(title);
    await input.press("Enter");
    await waitSave();
  };
  const newest = () => page.evaluate(()=>window.todoFixture.tasks.at(-1));
  const savedOff = () => notice.getByText("已保存，提醒未开启",{exact:true});
  async function assertSummaryDescription(id, title, expected) {
    const locator=summary(id);
    const name="查看安排："+title;
    await row(id).getByRole("button",{name,exact:true}).waitFor();
    // Preserve the visible tooltip for a clipped compact row, but supply the
    // accessible description explicitly rather than relying on title fallback.
    assert.equal(await locator.getAttribute("title"),expected);
    assert.equal(await locator.getAttribute("aria-description"),expected);
    const cdp=await page.context().newCDPSession(page);
    try {
      const {root}=await cdp.send("DOM.getDocument",{depth:0});
      const {nodeId}=await cdp.send("DOM.querySelector",{nodeId:root.nodeId,selector:'[data-task-id="'+id+'"] .schedule-summary'});
      const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{nodeId,fetchRelatives:false});
      assert.equal(nodes[0].role.value,"button");
      assert.equal(nodes[0].name.value,name);
      assert.equal(nodes[0].description?.value,expected,"tooltip must not duplicate the summary description");
    } finally {await cdp.detach();}
  }

  try {
    await page.clock.setFixedTime(new Date("2026-12-29T04:00:00Z"));
    await page.addInitScript({content:"("+installDesktopFixture.toString()+")("+JSON.stringify(seed)+");("+installReminderReads.toString()+")();"});
    await page.goto(base);
    await page.getByText("本机保存 · 无需联网",{exact:true}).waitFor({state:"attached"});
    await summary("timed").getByText("提醒已关闭",{exact:true}).waitFor();
    await assertSummaryDescription("timed","已存定时任务","提醒已关闭");
    const plannedOff=(await summary("planned").textContent()).trim();
    assert.ok(plannedOff.endsWith(" · 提醒已关闭"),plannedOff);
    await assertSummaryDescription("planned","另有计划的定时任务",plannedOff);
    assert.equal(await summary("date-only").count(),0);
    await page.getByRole("button",{name:/^已完成\s*1$/}).click();
    await row("finished").waitFor();
    assert.equal(await summary("finished").count(),0);

    await input.fill("明天15点核对材料");
    await input.dispatchEvent("compositionstart");
    await input.dispatchEvent("keydown",{key:"Enter",isComposing:true});
    assert.equal(await writes(),0);
    await input.dispatchEvent("compositionend");
    await input.press("Enter");
    await waitSave();
    await savedOff().waitFor();
    const task = await newest();
    assert.deepEqual([task.title,task.dueDate,task.dueTime,task.schedule],["核对材料","2026-12-30","15:00",undefined]);
    await summary(task.id).getByText("提醒已关闭",{exact:true}).waitFor();
    assert.equal(await isEnabled(),false);
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.reminderWrites),[]);
    if (process.env.TODO_STATUS_SCREENSHOT) await page.screenshot({path:process.env.TODO_STATUS_SCREENSHOT.replace(".png","-main-"+width+"-"+colorScheme+".png")});
    await offer.click();
    assert.equal(await isEnabled(),true);
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.reminderWrites),[true]);
    await summary("timed").waitFor({state:"detached"});
    assert.equal(await row("timed").getByRole("button",{name:"查看安排：已存定时任务",exact:true}).count(),0);
    const plannedOn=plannedOff.replace(" · 提醒已关闭","");
    await summary("planned").getByText(plannedOn,{exact:true}).waitFor();
    await assertSummaryDescription("planned","另有计划的定时任务",plannedOn);
    await offer.waitFor({state:"detached"});

    await create("明天17点整理档案");
    assert.equal(await notice.getByText(/提醒未开启|提醒已关闭/).count(),0);
    await setState(false);
    await summary("timed").waitFor();

    await input.fill("手动设置任务");
    await page.locator(".new-task .date-button").click();
    await button("添加时间").click();
    await page.getByLabel("截止时间",{exact:true}).fill("18:30");
    await button("确定").click();
    // A stale false must not leak into the success notice while the current read
    // is unresolved. A new true result removes the offer without any setting write.
    await page.evaluate(()=>{window.todoFixture.nextReminderRead="hold";});
    await input.press("Enter");
    await waitSave();
    await page.waitForFunction(()=>!!window.todoFixture.finishReminderRead);
    assert.equal(await savedOff().count(),0);
    assert.equal(await offer.count(),0);
    // A newer revision reads the confirmed true setting before the old false
    // reply arrives; the old response must not restore a disabled offer.
    const reads=await page.evaluate(()=>window.todoFixture.reminderReads);
    await setState(true);
    await page.waitForFunction(before=>window.todoFixture.reminderReads>before,reads);
    await page.evaluate(()=>window.todoFixture.finishReminderRead(false));
    await summary("timed").waitFor({state:"detached"});
    assert.deepEqual([(await newest()).title,(await newest()).dueTime],["手动设置任务","18:30"]);
    assert.equal(await offer.count(),0);

    await setState(false);
    await summary("timed").waitFor();
    // A lost response must not show success or duplicate a saved task on retry.
    await page.evaluate(()=>{window.todoFixture.failAfterCommit=true;});
    await input.fill("明天19点复核原回执");
    await input.press("Enter");
    await button("重试保存").waitFor();
    assert.equal(await savedOff().count(),0);
    const savedCount=await page.evaluate(()=>window.todoFixture.tasks.length);
    await button("重试保存").click();
    await waitSave();
    await savedOff().waitFor();
    assert.equal(await page.evaluate(()=>window.todoFixture.tasks.length),savedCount);
    const receipts=await page.evaluate(()=>window.todoFixture.calls.slice(-2));
    assert.deepEqual(receipts[0],receipts[1]);

    await page.evaluate(()=>{window.todoFixture.failAfterCommit=true;});
    await input.fill("明天19点归档已完成");
    await input.press("Enter");
    await button("重试保存").waitFor();
    // The immutable retry returns a current snapshot, not the historical
    // request's input. Another window has already completed the task.
    await page.evaluate(()=>{window.todoFixture.tasks.at(-1).completed=true;});
    await button("重试保存").click();
    await waitSave();
    assert.equal(await offer.count(),0);
    assert.equal(await savedOff().count(),0);
    assert.equal((await newest()).completed,true);

    await page.evaluate(()=>{window.todoFixture.nextReminderRead="fail";});
    await create("明天20点模拟读失败");
    assert.equal(await offer.count(),0);
    assert.equal(await savedOff().count(),0);
    assert.equal(await summary("timed").count(),0);
    await setState(false);
    await summary("timed").waitFor();

    // A different window may update the current task snapshot while the
    // reminder read for a just-confirmed save is pending. An unrelated timed
    // row still has a disabled label, but must not revive the save offer.
    for (const action of ["complete","remove","clearTime"]) {
      await page.evaluate(()=>{window.todoFixture.nextReminderRead="hold";});
      await create("明天21点跨窗口"+action);
      await page.waitForFunction(()=>!!window.todoFixture.finishReminderRead);
      const task=await newest();
      assert.equal(await offer.count(),0);
      const reads=await page.evaluate(()=>window.todoFixture.reminderReads);
      await page.evaluate(({id,action})=>{
        const state=window.todoFixture;
        const item=state.tasks.find(task=>task.id===id);
        if(action==="complete")item.completed=true;
        else if(action==="remove")state.tasks=state.tasks.filter(task=>task.id!==id);
        else item.dueTime=null;
        state.quickRevision++;
      },{id:task.id,action});
      await page.waitForFunction(before=>window.todoFixture.reminderReads>before,reads);
      await summary("timed").getByText("提醒已关闭",{exact:true}).waitFor();
      assert.equal(await offer.count(),0,action+" must invalidate the saved-task offer");
      assert.equal(await savedOff().count(),0);
      assert.equal(await summary(task.id).count(),0);
      await page.evaluate(async()=>{
        window.todoFixture.finishReminderRead(false);
        // Let both the discarded old response and its Vue update finish.
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      });
      assert.equal(await offer.count(),0,action+" late old read must not revive the offer");
      assert.equal(await savedOff().count(),0);
    }

    await create("明天交文件");
    assert.equal((await newest()).dueTime,null);
    assert.equal(await offer.count(),0);

    await input.evaluate(el=>{
      const data=new DataTransfer();data.setData("text/plain","明天交资料\n明天15点接力");
      el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
    });
    await button("确认添加 2 项").click();
    await notice.getByText("已添加 2 项待办 · 到期提醒已关闭",{exact:true}).waitFor();
    assert.equal(await isEnabled(),false);
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.reminderWrites),[true]);
    assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);
    assert.equal(await page.locator(".todo").evaluate(el=>el.scrollWidth===el.clientWidth),true);
    console.log("PASS reminder-off main",width,colorScheme);
  } finally { await page.close(); }
}

let browser;
try {
  for (let i=0;i<50;i++) {
    if (await fetch(base).then(response=>response.ok).catch(()=>false)) break;
    await sleep(200);
  }
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{})});
  for (const width of [320,540]) for (const scheme of ["light","dark"]) await check(browser,width,scheme);
} finally {await browser?.close();server.kill();}
