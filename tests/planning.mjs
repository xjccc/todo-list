import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";
import { checkChecklistIme } from "./checklist-ime.mjs";
import { verifyBatchList } from "./batch-list-ui.mjs";
import { alarmLabel, reminderHint, sceneIcon, suggestedLead } from "../src/intent.ts";
import { advanceTime, countdown, focusedTasks, unfinished } from "../src/tasks.ts";

const day = "2026-12-26";
const next = "2026-12-27";
const example = "今天下午三点开会，提前15分钟提醒";
const meeting = { id:"meeting", title:"开会", dueDate:day, dueTime:"15:00", completed:false, createdOrder:4, priority:"normal" };
const old = [1,2,3].map(i => ({...meeting, id:"old"+i, title:"报销"+i, dueDate:"2026-12-2"+i, createdOrder:i}));
const later = {...meeting, id:"later", dueDate:next, schedule:{planDate:day}};
const follow = {...meeting, id:"waiting", dueDate:null, dueTime:null, schedule:{waitingUntil:day+" 14:50"}};
const now = "14:40";
assert.equal(alarmLabel(day,"15:00",20,day,now),"14:40 提醒");
assert.equal(alarmLabel(day,"15:00",21,day,now),"14:39 提醒已过");
assert.equal(alarmLabel(next,"00:05",15,day,now),"23:50 提醒");
for (const [title,minutes,icon] of [
  ["开会",15,"people"],["线上会议",15,"video"],["去机场",30,"route"],["回电话",5,"phone"],
  ["提交周报",30,"document"],["报销",30,"wallet"],["跑步",15,"activity"],["取快递",5,"box"],
]) {
  assert.equal(suggestedLead(title,next,"09:00",day,now),minutes);
  assert.equal(reminderHint({...meeting,title},15,false).icon,icon);
}
assert.equal(suggestedLead("开会",day,"14:48",day,now),5);
assert.equal(suggestedLead("开会",day,"14:45",day,now),undefined);
for (const title of ["取消开会", "不开会", "禁止通话", "别给客户打电话", "是否去机场", "待确认开会时间",
  "无须打电话", "回电话待定", "停止通话", "无需回电话",
  "请勿给客户打电话", "切勿回电话", "避免给客户打电话", "切忌打电话", "莫要打电话", "勿忘取消会议"]) {
  assert.equal(sceneIcon(title),undefined,title);
  assert.equal(suggestedLead(title,day,"15:00",day,now),undefined,title);
  assert.deepEqual(reminderHint({...meeting,title},0,false),{icon:"bell",label:"待办提醒",text:""},title);
}
for (const title of ["别忘了回电话", "请勿忘记回电话", "不要忘了回电话", "莫忘回电话"]) {
  assert.equal(sceneIcon(title),"phone",title);
  assert.equal(suggestedLead(title,day,"15:00",day,now),5,title);
  assert.equal(reminderHint({...meeting,title},0,false).icon,"phone",title);
}
assert.equal(suggestedLead("开会",next,null,day,now),undefined);
assert.equal(reminderHint(meeting,0,true).icon,"follow");
assert.equal(reminderHint(meeting,-8,false).icon,"timer");
const items = [...old,meeting,later,follow];
assert.deepEqual(focusedTasks(items,day,{focus:"upcoming",count:3},now),[meeting,later]);
assert.deepEqual(focusedTasks(items,day,{focus:"deadline",count:3},now),old);
assert.deepEqual(unfinished([later,follow],day,"today",now),[later]);
assert.equal(unfinished([follow],day,"today","14:50").length,1);
assert.equal(countdown(meeting,day,now),"20 分钟后");
assert.equal(countdown(meeting,day,"15:00"),"现在到期");
assert.equal(countdown(meeting,day,"15:01"),"");
assert.equal(advanceTime("2027-01-01","00:05",15),"2026-12-31 23:50");
assert.equal(advanceTime("2028-03-01","00:30",60),"2028-02-29 23:30");
assert.equal(advanceTime("0001-01-01","00:00",1),"");
assert.equal(advanceTime("2026-12-26","15:00",999999999999),"");
const starred={...later,schedule:{focusDate:day}};
assert.deepEqual(focusedTasks([starred],day,{focus:"highlights",count:3},now),[starred]);
assert.deepEqual(focusedTasks([starred],next,{focus:"highlights",count:3},now),[]);

const server = await createServer({server:{host:"127.0.0.1",port:0,strictPort:false},logLevel:"error"});
let browser;
async function exercise(material,colorScheme,width) {
  const page = await browser.newPage({viewport:{width,height:460},timezoneId:"Asia/Shanghai",colorScheme});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-26T06:40:00Z"));
  await page.addInitScript(installDesktopFixture,{tasks:old,material});
  await page.goto(server.resolvedUrls.local[0]);
  const button=name=>page.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const input=page.getByRole("textbox",{name:"添加待办",exact:true});
  const saved=()=>page.getByText("本机保存 · 无需联网",{exact:true}).waitFor({state:"attached"});
  const data=()=>page.evaluate(()=>window.todoFixture.tasks);
  const fit=async locator=>{
    const box=await locator.evaluate(el=>[el.scrollWidth,el.clientWidth]);
    assert.ok(box[0]<=box[1]+1, "Horizontal overflow "+box);
  };
  async function shot(state) {
    await fit(page.locator(".todo"));
    if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/"+material+"-"+state+".png"});
  }
  async function setFocus(title) {
    await click("设为今日重点："+title);
    await saved();
  }
  async function paste(lines) {
    await input.evaluate((el,text)=>{
      const clipboardData=new DataTransfer();
      clipboardData.setData("text/plain",text);
      el.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
    },lines);
  }

  await saved();
  await input.fill("清空日期草稿");
  await click("新任务日期：今天");
  await click("明天");
  await button("新任务日期：明天").waitFor();
  await input.fill("");
  await button("新任务日期：今天").waitFor();
  await input.fill("明天交周报");
  await click("保留原文");
  await button("新任务日期：今天").waitFor();
  await input.fill("今天下午三点开会");
  await click("提前15分钟提醒");
  await page.locator(".suggest").filter({hasText:"14:45"}).waitFor();
  await shot("suggestion");
  await click("取消建议提醒");
  await click("提前15分钟提醒");
  await input.fill("下午三点回电话");
  assert.equal(await button("取消建议提醒").count(),0);
  await button("提前5分钟提醒").waitFor();
  await input.fill("下午三点开会，提前30分钟提醒");
  await page.getByText("14:30 提醒已过（已关闭）",{exact:true}).waitFor();
  await button("新任务日期：今天 15:00").waitFor();
  await shot("past-lead");
  await input.fill("明天下午三点参加项目启动会议讨论第一季度计划，提前15分钟提醒");
  const crossDay = page.locator(".parsed time");
  await page.getByText("明天 14:45 提醒（已关闭）",{exact:true}).waitFor();
  await fit(crossDay);
  await fit(page.locator(".parsed"));
  await input.fill(example);
  assert.equal(await page.locator(".suggest").count(),0);
  await page.locator(".parsed").getByText(/14:45/).waitFor();
  await shot("entry");
  await input.press("Enter");
  await saved();
  const created=(await data()).find(t=>t.title==="开会");
  assert.deepEqual([created.dueDate,created.dueTime,created.schedule.remindBefore],[day,"15:00",15]);
  const offNotice = page.getByText("已保存，提醒未开启");
  await offNotice.waitFor();
  await click("查看安排：开会");
  const dragCount = () => page.evaluate(() => window.todoFixture.dragCount ?? 0);
  const beforeDrag = await dragCount();
  await page.getByRole("heading",{name:"安排任务"}).click();
  assert.equal(await dragCount(),beforeDrag+1);
  await click("开启全部提醒");
  assert.equal(await dragCount(),beforeDrag+1);
  await page.getByText("应用提醒已关闭").waitFor({state:"detached"});
  await click("取消");
  await page.getByRole("dialog",{name:"安排任务"}).waitFor({state:"detached"});
  await offNotice.waitFor({state:"detached"});
  assert.equal(await page.evaluate(()=>window.todoFixture.reminders),true);
  await page.evaluate(()=>{window.todoFixture.reminders=false;});
  await input.fill("未提交草稿");
  await paste("明天交周报\n半小时后回电话\n下午四点发邮件");
  await click("取消");
  assert.equal(await input.inputValue(),"未提交草稿");
  assert.equal((await data()).length,4);
  await input.fill("");
  await paste("明天交周报\n半小时后回电话\n下午四点发邮件");
  await fit(page.getByRole("dialog"));
  await page.getByLabel("第 3 项标题").fill("发送邮件");
  await shot("batch");
  await page.evaluate(()=>window.todoFixture.failAfterCommit=true);
  await click("确认添加 3 项");
  await click("重试保存");
  await saved();
  assert.equal((await data()).length,7);
  const calls=await page.evaluate(()=>window.todoFixture.calls);
  assert.deepEqual(calls.at(-1),calls.at(-2));
  assert.equal((await data()).find(t=>t.title==="回电话").dueTime,"15:10");
  await click("任务操作：交周报");
  await click("计划与提醒…");
  const writes=()=>page.evaluate(()=>window.todoFixture.calls.length);
  const initial=await writes();
  await click("保存安排");
  assert.equal(await writes(),initial);
  await click("任务操作：交周报");
  await click("计划与提醒…");
  await page.getByLabel("计划执行").fill(day);
  await fit(page.getByRole("dialog"));
  await shot("schedule");
  await click("保存安排");
  await saved();
  await click("今天 7");
  assert.equal((await data()).find(t=>t.title==="交周报").dueDate,next);
  await setFocus("交周报");
  await setFocus("开会");
  await setFocus("发送邮件");
  await setFocus("回电话");
  await page.getByText(/今日重点已满/).waitFor();
  assert.equal((await data()).filter(t=>t.schedule?.focusDate===day).length,3);
  await click("任务操作：发送邮件");
  await click("计划与提醒…");
  const date=page.getByLabel("等待跟进",{exact:true});
  await click("明早 9 点");
  assert.equal(await date.inputValue(),next+"T09:00");
  assert.equal(await button("明早 9 点").getAttribute("aria-pressed"),"true");
  await date.fill(day+"T14:20");
  assert.equal(await button("保存安排").isDisabled(),true);
  await date.fill(day+"T14:50");
  await click("开启全部提醒");
  await page.getByText("应用提醒已关闭").waitFor({state:"detached"});
  await click("保存安排");
  await saved();
  assert.equal((await data()).find(t=>t.title==="发送邮件").schedule.focusDate,undefined);
  await button("今天 6").waitFor();
  assert.equal(await page.getByText(/今日重点已满/).count(),0);
  assert.equal(await button("任务操作：发送邮件").count(),0);
  await click("跟进 1");
  await button("任务操作：发送邮件").waitFor();
  await click("全部 7");
  await click("切换到悬浮窗");
  await page.setViewportSize({width:320,height:216});
  await click("切换悬浮排序：最重要");
  await click("接下来");
  await button("已逾期 · 3 项").waitFor();
  assert.equal(await page.locator(".focus-row").count(),3);
  await page.getByText(/20 分钟后/).waitFor();
  assert.ok(await button("已逾期 · 3 项").evaluate(el=>{
    const parent=el.closest(".compact-scroll");
    return el.getBoundingClientRect().bottom <= parent.getBoundingClientRect().bottom + 1;
  }),"接下来应能直接看到逾期折叠行");
  await shot("compact");
  await click("已逾期 · 3 项");
  assert.equal(await page.getByRole("list",{name:"已逾期"}).locator("li").count(),3);
  await click("已逾期 · 3 项");
  await click("切换悬浮排序：接下来");
  await click("今日重点");
  assert.equal(await page.locator(".focus-row").count(),2);
  await click("切换到单项贴条");
  await page.setViewportSize({width:320,height:148});
  await click("切换悬浮排序：今日重点");
  await click("接下来");
  await page.getByText("20 分钟后",{exact:false}).waitFor();
  assert.equal(await page.locator(".edge-row input[type=checkbox]").count(),1);
  assert.equal(await button("完成当前待办").count(),0);
  await shot("edge");
  await click("悬浮窗选项");
  await click("恢复完整清单");
  await page.setViewportSize({width,height:460});
  await page.clock.setFixedTime(new Date("2026-12-26T06:50:00Z"));
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await click("今天 7");
  await page.getByText("待跟进",{exact:true}).waitFor();
  await click("查看安排：发送邮件");
  await click("结束等待");
  await click("保存安排");
  await saved();
  await button("跟进 0").waitFor();
  await shot("full");
  await click("全部 7");
  await click("任务操作：开会");
  await click("计划与提醒…");
  const lead=page.locator("#before");
  await lead.fill("999999999999");
  assert.ok(await button("保存安排").isDisabled());
  await lead.fill("15");
  const icon = page.getByRole("combobox", {name:"任务图标", exact:true});
  const beforeOptions = await page.evaluate(()=>window.todoFixture.calls.length);
  await icon.click();
  await page.getByRole("option", {name:"材料", exact:true}).click();
  assert.equal(await icon.getAttribute("value"), "document");
  const repeat = page.getByRole("combobox", {name:"重复", exact:true});
  const repeatStart = (await repeat.boundingBox()).x;
  assert.ok(Math.abs((await icon.boundingBox()).x - repeatStart) <= 1, "任务图标和重复周期应与日期列对齐");
  await repeat.click();
  await fit(page.getByRole("listbox"));
  await shot("repeat-menu");
  await repeat.press("ArrowDown");
  await repeat.press("Escape");
  assert.equal(await repeat.getAttribute("value"), "");
  assert.ok(await repeat.evaluate(el=>document.activeElement===el));
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length), beforeOptions);
  await repeat.click();
  await page.getByRole("option", {name:"每周指定星期", exact:true}).click();
  await click("周一");
  assert.equal(await button("周六").getAttribute("aria-pressed"),"true");
  await page.locator("#repeat-until").fill("2027-01-02");
  const controls=await page.locator("#plan-date, #follow, #repeat-kind, #repeat-until").evaluateAll(nodes=>nodes.map(node=>{
    const {left,right,top,height}=node.getBoundingClientRect();
    const label=node.labels[0].getBoundingClientRect();
    return {left,right,height,offset:top+height/2-label.top-label.height/2};
  }));
  assert.equal(controls.length,4);
  assert.ok(Math.abs(controls[0].left-repeatStart)<=1,"开启重复不应移动输入列");
  for (const field of controls) {
    assert.ok(Math.abs(field.offset)<=1,"日期应与对应标签垂直居中");
    for (const side of ["left","right","height"])
      assert.ok(Math.abs(field[side]-controls[0][side])<=1,"计划、跟进和重复控件应对齐 "+side);
  }
  await fit(page.getByRole("dialog"));
  await shot("repeat");
  await click("保存安排");
  await saved();
  const meetingData=async()=> (await data()).find(t=>t.title==="开会"&&!t.completed);
  assert.deepEqual((await meetingData()).schedule.repeat,{kind:"weekly",weekdays:[1,6],until:"2027-01-02"});
  await click("查看安排：开会");
  assert.equal((await meetingData()).schedule.icon, "document");
  await icon.click();
  await page.getByRole("option", {name:"自动匹配", exact:true}).click();
  await repeat.click();
  await page.getByRole("option", {name:"每隔几天", exact:true}).click();
  await page.locator("#repeat-every").fill("2");
  await click("保存安排");
  await saved();
  assert.equal((await meetingData()).schedule.icon, undefined);
  assert.deepEqual((await meetingData()).schedule.repeat,{kind:"interval",every:2,until:"2027-01-02"});
  await click("任务操作：开会");
  await click("跳过本次");
  await saved();
  assert.equal((await meetingData()).dueDate,"2026-12-28");
  await page.getByRole("checkbox",{name:"完成：开会",exact:true}).click();
  await saved();
  assert.equal((await meetingData()).dueDate,"2026-12-30");
  assert.equal((await meetingData()).schedule.remindBefore,15);
  assert.equal((await data()).filter(t=>t.completed).length,1);
  await click("查看安排：开会");
  await click("停止重复");
  await click("保存安排");
  await saved();
  assert.equal((await meetingData()).schedule.repeat,undefined);
  await input.fill("明天上午九点出发");
  await click("提前30分钟提醒");
  await input.press("Enter");
  await saved();
  assert.equal((await data()).find(t=>t.title==="出发").schedule.remindBefore,30);

  // A reminder can check a step while the main window still has edits.
  const dialog=page.getByRole("dialog",{name:"安排任务"});
  const step=page.getByLabel("准备事项 1",{exact:true});
  await click("查看安排：出发");
  const beforeChecklist=await writes();
  for (const checklistWidth of [320,540]) {
    await page.setViewportSize({width:checklistWidth,height:460});
    await checkChecklistIme(page,dialog,"schedule-"+colorScheme+"-"+checklistWidth);
  }
  await page.setViewportSize({width,height:460});
  await click("添加步骤");
  await step.fill("取消前未保存的准备事项");
  await click("取消");
  await dialog.waitFor({state:"detached"});
  assert.equal(await writes(),beforeChecklist,"cancel checklist edits must not write");
  assert.equal((await data()).find(t=>t.title==="出发").schedule.checklist,undefined);
  await click("查看安排：出发");
  await click("添加步骤");
  await step.fill("带证件");
  await click("保存安排");
  await saved();
  await click("查看安排：出发");
  await step.fill("我的未保存草稿");
  await page.evaluate(()=>{
    const f=window.todoFixture;
    f.tasks.find(t=>t.title==="出发").schedule.checklist[0].done=true;
    f.quickRevision++;
  });
  const beforeConflict=await writes();
  await click("保存安排");
  await dialog.getByRole("alert").filter({hasText:"请先复制"}).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor();
  assert.equal(await step.inputValue(),"我的未保存草稿");
  assert.equal(await button("保存安排").count(),0);
  await fit(dialog);
  await fit(dialog.locator(".fields"));
  assert.ok(await step.evaluate(el=>el.clientWidth>=130),"准备事项应能看清和选择文字");
  for (const name of ["放弃草稿","放弃并重读"]) {
    assert.ok(await button(name).evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return rect.top>=0 && rect.bottom<=innerHeight && el.contains(document.elementFromPoint(rect.x+5,rect.y+10));
    }),name+"应可直接点击");
  }
  await dialog.locator("form").evaluate(form=>form.requestSubmit());
  assert.equal(await writes(),beforeConflict+1);
  await click("放弃并重读");
  await button("保存安排").waitFor();
  assert.equal(await step.inputValue(),"带证件");
  assert.equal(await page.getByLabel("勾选步骤 1").isChecked(),true);
  assert.equal(await writes(),beforeConflict+1,"重读不得覆盖新步骤");

  await step.fill("带身份证");
  await page.evaluate(()=>{ window.todoFixture.failAfterCommit=true; });
  await dialog.locator("form").evaluate(form=>{form.requestSubmit();form.requestSubmit();});
  await button("重试保存").waitFor();
  assert.equal(await dialog.count(),0,"回执未知时主窗口的重试按钮必须可用");
  assert.equal(await writes(),beforeConflict+2,"重复提交只发一个请求");
  await click("重试保存");
  await saved();
  const retries=await page.evaluate(()=>window.todoFixture.calls.slice(-2));
  assert.deepEqual(retries[0],retries[1]);
  assert.deepEqual((await data()).find(t=>t.title==="出发").schedule.checklist,[{text:"带身份证",done:true}]);
  assert.equal(await dialog.count(),0);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS: daily planning, batch retry, focus, follow-up, countdown & recurrence",material,colorScheme,width);
}

// Pin the current day's visible highlights in the same keyed list. All other
// tasks keep their original deadline order, including the floating window.
async function exercisePinnedFocus(material,colorScheme,width) {
  const local = "2026-12-26T15:59:00Z"; // 23:59 in Asia/Shanghai.
  const seed = Array.from({length:20}, (_,i) => ({
    id:"pin-"+(i+1), title:"合成待办 "+(i+1), dueDate:i<17?"2026-12-24":day,
    dueTime:i<17?null:"18:00", completed:false, createdOrder:i+1, priority:"normal",
    ...([8,14,19].includes(i)?{schedule:{focusDate:day}}:{}),
  })).reverse();
  const page=await browser.newPage({viewport:{width,height:460},timezoneId:"Asia/Shanghai",colorScheme});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date(local));
  await page.addInitScript(installDesktopFixture,{tasks:seed,material});
  await page.goto(server.resolvedUrls.local[0]);
  const button=name=>page.getByRole("button",{name,exact:true});
  const list=page.locator(".list-area > .task-list");
  const row=id=>list.locator('[data-task-id="'+id+'"]');
  const header=()=>page.locator(".today-focus-heading");
  const tasks=()=>page.evaluate(()=>window.todoFixture.tasks);
  const writes=()=>page.evaluate(()=>window.todoFixture.calls.length);
  async function verify(dayValue,time,view="today") {
    const sorted=unfinished(await tasks(),dayValue,view,time);
    const expected=view==="today"?[
      ...sorted.filter(task=>task.schedule?.focusDate===dayValue),
      ...sorted.filter(task=>task.schedule?.focusDate!==dayValue),
    ]:sorted;
    const ids=expected.map(task=>task.id);
    await page.waitForFunction(ids=>JSON.stringify([...document.querySelectorAll(".list-area > .task-list > .task-row")].map(row=>row.dataset.taskId))===JSON.stringify(ids),ids,{timeout:5000});
    const count=view==="today"?sorted.filter(task=>task.schedule?.focusDate===dayValue).length:0;
    if(count) await page.getByRole("heading",{name:"今日重点 "+count+"/3",exact:true}).waitFor();
    else assert.equal(await header().count(),0);
    const separator=list.locator(".after-today-focus");
    assert.equal(await separator.count(),count > 0 && count < expected.length ? 1 : 0);
    if(count > 0 && count < expected.length) assert.equal(await separator.getAttribute("data-task-id"),ids[count]);
    assert.equal(new Set(ids).size,expected.length);
    assert.deepEqual(await list.locator(".task-row").evaluateAll(rows=>rows.map(row=>row.dataset.taskId)),ids);
  }
  await button("今天 20").waitFor();
  await verify(day,"23:59","all");
  assert.equal(await writes(),0);
  await button("今天 20").click();
  await verify(day,"23:59");
  assert.deepEqual(await list.locator(".task-row").evaluateAll(rows=>rows.slice(0,3).map(row=>row.dataset.taskId)),["pin-9","pin-15","pin-20"]);
  assert.equal(await writes(),0);
  assert.ok(await page.locator(".todo").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  // The existing narrow-layout tab contract must actually hide its icons:
  // double-digit counts otherwise overlap neighbouring view labels.
  assert.ok(await page.locator(".tabs button .ui-icon").evaluateAll(icons=>icons.every(icon=>getComputedStyle(icon).display==="none")));
  assert.ok(await page.locator(".tabs button").evaluateAll(buttons=>buttons.every(button=>button.scrollWidth<=button.clientWidth+1)));

  if(process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/"+material+"-today-priority.png"});

  // Focus remains on the same actionable star after its row moves.
  const unstar=button("取消今日重点：合成待办 9");
  await unstar.focus();
  await unstar.press("Space");
  await button("设为今日重点：合成待办 9").waitFor();
  await verify(day,"23:59");
  assert.ok(await button("设为今日重点：合成待办 9").evaluate(el=>el===document.activeElement),"Keyboard focus must survive unpinning");
  const star=button("设为今日重点：合成待办 9");
  await star.press("Space");
  await button("取消今日重点：合成待办 9").waitFor();
  await verify(day,"23:59");
  assert.ok(await button("取消今日重点：合成待办 9").evaluate(el=>el===document.activeElement),"Keyboard focus must survive pinning");
  assert.equal(await writes(),2);

  // Completing and scheduling a highlighted task for later exclude it from
  // Today's pinned group, without changing other tasks' relative order.
  await row("pin-9").getByRole("checkbox").click();
  await button("今天 19").waitFor();
  await verify(day,"23:59");
  await button("任务操作：合成待办 15").click();
  await button("计划与提醒…").click();
  await page.getByLabel("等待跟进",{exact:true}).fill(next+"T00:30");
  await button("保存安排").click();
  await button("今天 18").waitFor();
  await verify(day,"23:59");

  // Rollover updates eligibility and pin count. Editing remains a single
  // component even though its visible position changes.
  await button("修改：合成待办 20").click();
  const editor=row("pin-20").getByRole("textbox",{name:"修改任务标题"});
  await editor.fill("跨午夜未提交草稿");
  await editor.evaluate(el=>el.setSelectionRange(1,4));
  const before=await writes();
  await page.clock.setFixedTime(new Date("2026-12-26T16:00:00Z"));
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await verify(next,"00:00");
  await editor.waitFor();
  assert.equal(await editor.inputValue(),"跨午夜未提交草稿");
  assert.deepEqual(await editor.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,1,4]);
  assert.equal(await writes(),before,"Reordering must not silently commit the draft");
  await editor.press("Enter");
  await button("修改：跨午夜未提交草稿").waitFor();
  assert.equal((await tasks()).find(task=>task.id==="pin-20").title,"跨午夜未提交草稿");

  await button("跟进 1").click();
  await verify(next,"00:00","waiting");
  await button("全部 19").click();
  await verify(next,"00:00","all");

  // A task included only through its star must stop belonging to Today when
  // the date rolls over. Keep its active editor temporarily, not its old star
  // or count, and let an explicit save remove the now-ineligible row.
  await row("pin-2").getByRole("button",{name:/^调整日期/}).click();
  await button("清除日期").click();
  await button("设为今日重点：合成待办 2").click();
  await button("今天 18").click();
  await verify(next,"00:00");
  await button("修改：合成待办 2").click();
  const undatedEditor=row("pin-2").getByRole("textbox",{name:"修改任务标题"});
  await undatedEditor.fill("过期重点的未提交草稿");
  await undatedEditor.evaluate(el=>el.setSelectionRange(2,5));
  const beforeExpiry=await writes();
  await page.clock.setFixedTime(new Date("2026-12-27T16:00:00Z"));
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await button("今天 18").waitFor();
  await header().waitFor({state:"detached"});
  assert.equal(await undatedEditor.inputValue(),"过期重点的未提交草稿");
  assert.deepEqual(await undatedEditor.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,2,5]);
  assert.equal(await writes(),beforeExpiry);
  await undatedEditor.press("Enter");
  await row("pin-2").waitFor({state:"detached"});
  assert.equal((await tasks()).find(task=>task.id==="pin-2").title,"过期重点的未提交草稿");
  await verify("2026-12-28","00:00");
  assert.equal(await writes(),beforeExpiry+1);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS: today pinned focus order, keyboard, rollover & draft",material,colorScheme,width);
}

try {
  await server.listen();
  browser = await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE || undefined});
  await exercise("liquidGlass","light",360);
  await exercise("mica","dark",320);
  await exercisePinnedFocus("liquidGlass","light",360);
  await exercisePinnedFocus("mica","dark",320);
  for (const colorScheme of ["light","dark"]) for (const width of [320,540]) {
    const page = await browser.newPage({viewport:{width,height:460},timezoneId:"Asia/Shanghai",colorScheme});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",route=>route.request().url().startsWith("http://127.0.0.1:")?route.continue():route.abort());
    await page.clock.setFixedTime(new Date("2026-12-31T15:58:00Z"));
    await page.addInitScript(installDesktopFixture,{tasks:[],material:colorScheme==="light"?"liquidGlass":"mica"});
    await page.goto(server.resolvedUrls.local[0]);
    await verifyBatchList(page,"main");
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
