import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";

const day = "2026-12-26";
const now = day + " 14:40";
const tasks = ["医院复查","回电话","准备会议"].map((title,index) => ({
  id: "task-" + index, title, dueDate: day, dueTime: "15:00", completed:false,
  createdOrder:index+1, priority:"normal"
}));
tasks[0].schedule = {
  icon:"health", hint:"出发前检查随身物品", remindBefore:20,
  checklist:[{text:"医保卡",done:false},{text:"上次的检查报告",done:false}]
};
const entries = tasks.map((task,index) => ({
  task, fireAt:day + [" 14:40"," 14:30"," 14:50"][index], followUp:false,
  token:"token-"+index, occurrence:"event-"+index
}));
const hours = {
  lunch:{enabled:false,start:"12:00",end:"13:30"},
  night:{enabled:false,start:"22:00",end:"07:00"},
  passHigh:false, pauseUntil:null
};
const server = await createServer({server:{host:"127.0.0.1",port:0,strictPort:false},logLevel:"error"});
let browser;

async function shot(page, name) {
  if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/"+name+".png"});
}

async function center(material, colorScheme, width) {
  const page = await browser.newPage({viewport:{width,height:460},timezoneId:"Asia/Shanghai",colorScheme});
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on("pageerror",error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-26T06:40:00Z"));
  await page.addInitScript({content:`
    (${installDesktopFixture.toString()})(${JSON.stringify({tasks,material})});
    const api=window.__TAURI_INTERNALS__, fallback=api.invoke;
    const fixture = window.centerFixture = ${JSON.stringify({entries,hours,now,answers:[],saves:[]})};
    api.invoke=async (command,args)=>{
      if (command==="reminder_center") {
        return structuredClone({
          now:fixture.now, enabled:window.todoFixture.reminders, muted:!!fixture.hours.pauseUntil,
          hours:fixture.hours, entries:args.listing && window.todoFixture.reminders ? fixture.entries : []
        });
      }
      if (command==="save_quiet_hours") {
        fixture.saves.push(structuredClone(args));
        fixture.hours=structuredClone(args.hours);
        if (args.pauseMinutes===60) fixture.hours.pauseUntil="2026-12-26 15:40";
        if (args.pauseMinutes===0) fixture.hours.pauseUntil=null;
        return;
      }
      if (command==="answer_center") {
        fixture.answers.push(structuredClone(args));
        fixture.entries=fixture.entries.filter(e=>e.token!==args.token);
        if(fixture.loseResponse){fixture.loseResponse=false; throw "模拟回执丢失";}
        return;
      }
      return fallback(command,args);
    };
  `});
  await page.goto(server.resolvedUrls.local[0]);
  const button = name => page.getByRole("button",{name,exact:true});
  const open = () => button("提醒中心").click();
  const modal = page.getByRole("dialog",{name:"提醒中心"});
  const fits = async () => {
    assert.ok(await modal.evaluate(el=>el.clientWidth>=el.scrollWidth && el.getBoundingClientRect().bottom<=innerHeight));
    assert.ok(await modal.locator(".body").evaluate(el=>el.clientWidth>=el.scrollWidth));
  };
  await open();
  await button("开启全部提醒").click();
  await modal.getByText("出发前检查随身物品").waitFor();
  for (const label of ["待处理","已错过","稍后提醒"]) await modal.getByRole("heading",{name:new RegExp(label)}).waitFor();
  await fits();
  await shot(page,material+"-center");
  await modal.locator("summary").click();
  const night=modal.getByRole("checkbox",{name:"夜间免打扰"});
  await night.click();
  await page.waitForFunction(()=>window.centerFixture.hours.night.enabled);
  const start = modal.getByLabel("夜间开始");
  await start.fill("21:03");
  assert.equal(await page.evaluate(()=>window.centerFixture.saves.length),1,"输入途中不能提交中间值");
  assert.ok(await start.evaluate(node=>node === document.activeElement));
  await start.fill("21:30");
  await start.press("Enter");
  await page.waitForFunction(()=>window.centerFixture.hours.night.start==="21:30");
  await modal.getByLabel("夜间结束").fill("21:30");
  await modal.getByLabel("夜间结束").blur();
  await modal.getByText("请设置不同的开始和结束时间").waitFor();
  assert.equal(await page.evaluate(()=>window.centerFixture.saves.length),2);
  await modal.getByRole("checkbox",{name:"允许高优先级任务提醒"}).click();
  await button("1 小时").click();
  await button("结束临时免打扰").waitFor();
  await modal.getByText("暂停至 15:40").waitFor();
  await fits();
  await shot(page,material+"-quiet");
  await button("关闭提醒中心").click();
  await open();
  await modal.locator("summary").click();
  assert.equal(await modal.getByLabel("夜间开始").inputValue(),"21:30");
  assert.ok(await night.isChecked());
  assert.equal(await modal.getByLabel("夜间结束").inputValue(),"07:00");
  assert.ok(await modal.getByRole("checkbox",{name:"允许高优先级任务提醒"}).isChecked());
  await button("结束临时免打扰").click();
  await modal.locator("summary").click();
  await button("取消稍后提醒").click();
  await button("查看安排：准备会议").waitFor({state:"detached"});
  await page.evaluate(()=>window.centerFixture.loseResponse=true);
  await modal.getByRole("article",{name:"回电话"}).getByRole("button",{name:"稍后再提醒"}).click();
  await modal.getByText("模拟回执丢失").waitFor();
  await button("查看安排：回电话").waitFor({state:"detached"});
  assert.deepEqual(await page.evaluate(()=>window.centerFixture.answers),[
    {token:"token-2",action:"dismiss"}, {token:"token-1",action:"snooze"}
  ]);
  await modal.getByRole("button",{name:"查看安排：医院复查"}).click();
  await page.getByRole("dialog",{name:"安排任务"}).waitFor();
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS: reminder center, quiet periods, temporary pause, per-item actions, lost response and schedule jump",material,width);
}

async function popup() {
  const page = await browser.newPage({viewport:{width:320,height:248},reducedMotion:"no-preference"});
  page.setDefaultTimeout(5500);
  await page.addInitScript(card=>{
    window.isTauri=true;
    const f=window.popupFixture={card, plays:[], checks:[]};
    window.__TAURI_INTERNALS__={
      metadata:{currentWindow:{label:"reminder"},currentWebview:{label:"reminder"}},
      transformCallback(callback){ f.notify=callback; return 1; },
      async invoke(command,args){
        if(command==="plugin:event|listen")return 1;
        if(command==="reminder_current")return structuredClone(f.card);
        if(command==="play_due_effect"){ f.plays.push(args);return; }
        if(command==="reminder_check"){
          f.checks.push(args);
          if(args.token!==f.card.token)throw "stale token";
          f.card.task.schedule.checklist[args.index].done=args.done;
          f.card.token+="x";
          return;
        }
        throw Error(command);
      }
    };
  },{...entries[0], now, theme:"light", surface:"system", material:"liquidGlass"});
  await page.goto(server.resolvedUrls.local[0]);
  const box=page.getByRole("checkbox",{name:"医保卡"});
  await page.getByText("出发前检查随身物品").waitFor();
  await box.click();
  await page.getByRole("checkbox",{name:"医保卡",checked:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.popupFixture.checks),[{token:"token-0",index:0,done:true}]);
  assert.equal(await page.evaluate(()=>window.popupFixture.plays.length),1);
  await shot(page,"reminder-checklist");
  await box.focus();
  await page.keyboard.down("Space");
  await page.evaluate(()=>{
    const f=window.popupFixture;
    f.card.token="changed";
    f.card.task.schedule.checklist[0]={text:"身份证",done:false};
    f.notify({});
  });
  const replacement = page.getByRole("checkbox",{name:"身份证"});
  await replacement.waitFor();
  await page.keyboard.up("Space");
  assert.equal(await page.evaluate(()=>window.popupFixture.checks.length),1,"不能勾选被另一窗口替换的准备项");
  await replacement.press("Space");
  await page.getByRole("checkbox",{name:"身份证",checked:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.popupFixture.checks.length),2);
  await page.evaluate(()=>{
    const f=window.popupFixture;
    f.card.occurrence="catch-up";
    f.card.fireAt="2026-12-26 14:30";
    f.card.task.title="复查所需准备".repeat(80);
    f.card.task.schedule.hint="很长的提醒".repeat(30);
    f.card.task.schedule.checklist=Array.from({length:20},(_,i)=>({text:"准备事项"+i,done:false}));
    f.notify({});
  });
  await page.getByRole("checkbox",{name:"准备事项19"}).waitFor();
  assert.equal(await page.evaluate(()=>window.popupFixture.plays.length),1,"补发不能反复播放全屏动效");
  assert.ok(await page.locator(".reminder-window").evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
  await page.getByRole("checkbox",{name:"准备事项19"}).click();
  await page.getByRole("checkbox",{name:"准备事项19",checked:true}).waitFor();
  const rect=await page.getByRole("button",{name:"完成",exact:true}).boundingBox();
  assert.ok(rect && rect.y+rect.height<=248);
  await page.close();
  console.log("PASS: 320x248 reminder checklist, live token update, scroll access and silent catch-up");
}

try {
  await server.listen();
  browser = await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE ? {executablePath:process.env.BROWSER_EXECUTABLE}: {})});
  await center("liquidGlass","light",360);
  await center("mica","dark",320);
  await popup();
} finally {
  await browser?.close();
  await server.close();
}
