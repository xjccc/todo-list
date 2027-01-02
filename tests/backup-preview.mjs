// Real main-window interaction; all storage commands are synthetic IPC.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { installDesktopFixture } from "./desktop-fixture.mjs";
import { compareRestoreTasks, sameRestoreSnapshot } from "../src/backupPreview.ts";

const port = Number(process.env.TODO_BACKUP_TEST_PORT || 1462);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port",String(port),"--strictPort"], {stdio:"inherit"});
const screenshots = process.env.TODO_BACKUP_SCREENSHOTS;
if(screenshots) await mkdir(screenshots, {recursive:true});
const task = (id,title,overrides={}) => ({id,title,dueDate:null,dueTime:null,completed:false,createdOrder:1,priority:"normal",...overrides});
const current = [task("a","本机新任务"),task("b","共同任务", {createdOrder:2,dueDate:"2026-12-28"}),task("c","当前已完成", {createdOrder:3,completed:true})];
const backup = {version:5,tasks:[task("d","备份新增任务", {createdOrder:4}),task("b","共同任务的旧标题", {createdOrder:2,dueDate:"2026-12-27",completed:true}),task("e","备份另一项", {createdOrder:5})]};
// Native optional defaults, object key ordering, and task list ordering are not
// changes; all actual task fields including nested schedule and order are.
const sample=task("same","样例",{schedule:{checklist:[{text:"准备",done:false}],focusDate:"2026-12-28"}});
const reordered={schedule:{focusDate:"2026-12-28",checklist:[{done:false,text:"准备"}]},id:"same",title:"样例",dueDate:null,completed:false,createdOrder:1,priority:"normal"};
assert.ok(sameRestoreSnapshot([sample,current[0]],[current[0],reordered]));
assert.equal(compareRestoreTasks([sample],[reordered]).changed.length,0);
for(const overwrite of [{title:"变化"},{dueDate:"2026-12-29"},{dueTime:"09:00"},{completed:true},{createdOrder:2},{priority:"high"},{schedule:{checklist:[{text:"准备",done:true}],focusDate:"2026-12-28"}}]) {
  const changed={...sample,...overwrite};
  assert.ok(!sameRestoreSnapshot([sample],[changed]));
  assert.equal(compareRestoreTasks([sample],[changed]).changed.length,1);
}
let browser;
async function pageFor(width,colorScheme="light") {
  const page=await browser.newPage({viewport:{width,height:width===320?460:640},colorScheme,timezoneId:"Asia/Shanghai"});
  await page.addInitScript(installDesktopFixture,{tasks:current,material:"opaque"});
  // Extend only this fixture, with synthetic read error/in-flight gates.
  await page.addInitScript(() => {
    // Installed on load before Vue application boot.
    const wrap = () => {
      const original=window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke=async (command,args)=>{
        const f=window.todoFixture;
        if(command==="list_tasks" && f.rejectBackupTaskRead){f.taskReads++;throw Error("synthetic list read failed");}
        return original(command,args);
      };
    };
    if(window.__TAURI_INTERNALS__?.invoke) wrap();
    else document.addEventListener("DOMContentLoaded",wrap,{once:true});
  });
  await page.goto(base);
  await page.getByText("本机保存 · 无需联网",{exact:true}).waitFor({state:"attached"});
  await page.evaluate(value=>window.todoFixture.nextBackup=value,backup);
  await page.getByRole("button",{name:"更多设置"}).click();
  await page.getByRole("button",{name:"备份与恢复"}).click();
  const pick=page.getByRole("button",{name:"从文件恢复"});
  await pick.waitFor();
  return {page,pick};
}
async function calls(page) { return page.evaluate(()=>window.todoFixture.calls.filter(x=>x.operation.type==="restore").length); }

try {
  for(let i=0;i<50;i++) {if(await fetch(base).then(r=>r.ok).catch(()=>false))break; if(i===49)throw Error("Vite not ready"); await sleep(200);}
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{})});
  console.log("Chromium",browser.version());
  for(const [width,theme] of [[320,"light"],[320,"dark"],[540,"light"],[540,"dark"]]) {
    const {page,pick}=await pageFor(width,theme);
    const dialog=page.getByRole("dialog");
    const button=name=>dialog.getByRole("button",{name,exact:true});
    function text(value){return dialog.getByText(value,{exact:true});}
    async function preview(){
      const reads=await page.evaluate(()=>window.todoFixture.taskReads);
      await pick.click();
      await button("确认替换").waitFor();
      assert.ok(await page.evaluate(()=>window.todoFixture.taskReads)>reads,"opening preview must reread local tasks");
    }
    async function fresh(){
      await button("重新核对").click();
      await button("确认替换").waitFor();
    }
    await preview();
    await text("恢复 3 条任务？").waitFor();
    await text("3 条 · 未完成 2").first().waitFor();
    assert.equal(await text("3 条 · 未完成 2").count(),2);
    await dialog.getByRole("heading",{name:"将移出清单 2 条"}).waitFor();
    await dialog.getByRole("heading",{name:"将加入清单 2 条"}).waitFor();
    await text("本机新任务").waitFor(); await text("备份新增任务").waitFor();
    const replacement=text("将替换本机全部任务，确认前会再次核对。");
    const actions=text("恢复会停用现有待办绑定的自定义操作，请到执行中心核对。");
    await actions.waitFor();
    const sameId=text("同一任务 ID 内容不同 1 条，恢复时以备份为准。");
    await replacement.waitFor(); await sameId.waitFor();
    for(const element of [replacement,actions,sameId])assert.ok(await element.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest(".dialog-content").getBoundingClientRect().bottom));
    assert.equal(await button("取消").evaluate(el=>el===document.activeElement),true);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await button("确认替换").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    assert.ok(await dialog.getByRole("heading",{name:"恢复 3 条任务？"}).evaluate(el=>el.getBoundingClientRect().top>=0));
    if(screenshots)await page.screenshot({path:`${screenshots}/backup-${width}-${theme}.png`});
    if(width===320) {
      const details=dialog.getByRole("region",{name:"恢复详情"});
      await details.focus();
      await page.keyboard.press("End");
      await page.waitForFunction(()=>{const el=document.querySelector(".dialog-content");return el.scrollHeight-el.clientHeight-el.scrollTop<=1;});
      assert.ok(await button("确认替换").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
    assert.equal(await calls(page),0);
    assert.ok(await pick.evaluate(el=>el===document.activeElement));

    // An update while the modal holds the quick-entry lock must block old
    // confirmation; refresh then explicit confirmation is required.
    await preview();
    await page.evaluate(value=>{window.todoFixture.tasks.push(value);window.todoFixture.quickRevision++;},
      task("late","核对后新任务",{createdOrder:6}));
    const reads=await page.evaluate(()=>window.todoFixture.taskReads);
    await button("确认替换").click();
    await text("本机清单已变化，请重新核对后再确认。未执行恢复。").waitFor();
    assert.ok(await page.evaluate(()=>window.todoFixture.taskReads)>reads);
    assert.equal(await calls(page),0); assert.equal(await button("确认替换").count(),0);
    await fresh();
    await text("4 条 · 未完成 3").waitFor();
    await text("核对后新任务").waitFor();
    // A same-ID mutation is stale even when counts are unchanged.
    await page.evaluate(()=>{window.todoFixture.tasks.find(t=>t.id==="b").dueDate="2026-12-29";});
    await button("确认替换").click();
    await text("本机清单已变化，请重新核对后再确认。未执行恢复。").waitFor();
    assert.equal(await calls(page),0);
    await fresh();

    // Latest read failure must never restore using the older diff.
    await page.evaluate(()=>window.todoFixture.rejectBackupTaskRead=true);
    await button("确认替换").click();
    await text("无法核对本机清单，请重新核对。未执行恢复。").waitFor();
    assert.equal(await calls(page),0);assert.equal(await button("确认替换").count(),0);
    await button("重新核对").click();
    await text("无法读取本机清单，请重新核对。未执行恢复。").waitFor();
    assert.equal(await calls(page),0);
    await page.evaluate(()=>window.todoFixture.rejectBackupTaskRead=false);
    await fresh();
    // Two synchronous clicks while the read is pending must be single-flight.
    await page.evaluate(()=>window.todoFixture.delayTaskRead=true);
    await button("确认替换").evaluate(el=>{el.click();el.click();});
    await page.getByText("已恢复，原清单已存入本机快照",{exact:true}).waitFor();
    assert.equal(await calls(page),1);
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.tasks),[...backup.tasks].sort((a,b)=>a.createdOrder-b.createdOrder));
    await page.close();
    console.log("PASS",width,theme,"diff, stale, read failures, cancel, single-flight restore (synthetic IPC)");
  }
  // Read failure entering preview, empty backup, long titles, capped lists and
  // legacy optional fields. Nothing in these cases writes storage.
  const {page,pick}=await pageFor(320);
  const dialog=page.getByRole("dialog");
  await page.evaluate(()=>{window.todoFixture.rejectBackupTaskRead=true;});
  await pick.click();
  await dialog.getByText("无法读取本机清单，请重新核对。未执行恢复。",{exact:true}).waitFor();
  assert.equal(await dialog.getByRole("button",{name:"确认替换"}).count(),0);
  assert.equal(await calls(page),0);
  await dialog.getByRole("button",{name:"取消",exact:true}).click();
  await page.evaluate(value=>{window.todoFixture.rejectBackupTaskRead=false;window.todoFixture.nextBackup={version:5,tasks:[]}; window.todoFixture.tasks= value;},
    [task("a","非常长的标题".repeat(25)),...Array.from({length:4},(_,i)=>task("x"+i,"额外任务"+i,{createdOrder:i+2}))]);
  await pick.click();
  await dialog.getByText("恢复 0 条任务？",{exact:true}).waitFor();
  await dialog.getByRole("heading",{name:"将移出清单 5 条"}).waitFor();
  await dialog.getByRole("heading",{name:"将加入清单 0 条"}).waitFor();
  await dialog.getByText("另有 2 条",{exact:true}).waitFor();
  assert.equal(await dialog.getByRole("listitem").count(),4);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.ok(await dialog.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1));
  if(screenshots)await page.screenshot({path:`${screenshots}/backup-empty-320.png`});
  await dialog.getByRole("button",{name:"取消",exact:true}).click();
  await page.evaluate(value=>{
    window.todoFixture.tasks=[value];
    window.todoFixture.nextBackup={version:1,tasks:[{createdOrder:1,completed:false,title:value.title,id:value.id,dueDate:null}]};
  },task("legacy","旧版任务"));
  await pick.click();
  await dialog.getByText("同一任务 ID 内容不同 0 条，恢复时以备份为准。",{exact:true}).waitFor();
  await dialog.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(await calls(page),0);
  await page.close();
  console.log("PASS initial read failure, empty/long-title capped diff, legacy defaults; zero writes");
} finally {await browser?.close();server.kill();}
