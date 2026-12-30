import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import { todayPreparation, remainingPreparation } from "./preparation.ts";
import { preparationFixture, today, now } from "./preparation-fixture.ts";
import { unfinished } from "../../src/tasks.ts";
const expected = [
  [["项目会议",["投影线","会议材料"]],["下午外出",["身份证"]],["提交报告",["核对附件"]]],
  [["培训演练",["演示遥控器","练习题"]],["取维修设备",["工牌"]],["测试小结",["核查截图"]]],
];
const project = (tasks,date=today,time=now) => remainingPreparation(todayPreparation(tasks,date,time));
const names = rows => rows.map(row=>[row.title,row.items.map(item=>item.text)]);
for (const alternate of [false,true]) {
  const tasks = preparationFixture(alternate), before = JSON.stringify(tasks);
  for (const t of tasks) { for (const i of t.schedule?.checklist??[]) Object.freeze(i); if(t.schedule?.checklist)Object.freeze(t.schedule.checklist); if(t.schedule)Object.freeze(t.schedule); Object.freeze(t); } Object.freeze(tasks);
  const rows = todayPreparation(tasks,today,now);
  assert.deepEqual(rows.map(row=>row.id), unfinished(tasks,today,"today",now).map(row=>row.id));
  assert.deepEqual(names(project(tasks)),expected[Number(alternate)]);
  assert.equal(rows.length,5);
  assert.equal(project(tasks,"2026-12-30","15:59").some(row=>row.id==="waiting"),false);
  assert.equal(project(tasks,"2026-12-30","16:00").some(row=>row.id==="waiting"),true);
  assert.equal(project(tasks,"2026-12-31",now).some(row=>row.id==="future"),true);
  assert.deepEqual(project(tasks,"2026-02-30",now),[]);
  assert.deepEqual(project(tasks,today,"24:00"),[]);
  assert.equal(project(tasks).flatMap(row=>row.items).length,4);
  assert.equal(JSON.stringify(tasks),before);
}
assert.deepEqual(project([]),[]);
const duplicates = ["a","b"].map((id,createdOrder)=>({id,title:"同名任务",createdOrder,priority:"normal",completed:false,dueDate:today,schedule:{checklist:[{text:"同名准备项",done:false},{text:"同名准备项",done:false}]}}));
assert.deepEqual(project(duplicates).map(row=>[row.id,row.items.length]),[["a",2],["b",2]]);
const focus = {...duplicates[0],dueDate:null,schedule:{...duplicates[0].schedule,focusDate:today}};
assert.equal(project([focus]).length,1);
const recurring = {...duplicates[0],dueDate:"2026-12-31",schedule:{...duplicates[0].schedule,repeat:{kind:"daily"}}};
assert.equal(project([recurring]).length,0);
assert.equal(project([{...recurring,dueDate:"2028-02-29"}],"2028-02-29",now).length,1);
assert.equal(project([{...recurring,dueDate:"2027-01-01"}],"2027-01-01",now).length,1);
console.log("Preparation domain: production Today order, both fixtures, waiting boundary, planned future due, invalid date/time, duplicate text/id, focus, recurrence and calendar boundaries; no mutation passed.");
const shots=process.env.TODO_SHOTS;
if(shots)await mkdir(shots,{recursive:true});
const server=await createServer({server:{host:"127.0.0.1",port:0,strictPort:false,hmr:false},logLevel:"error"});
let browser;
try {
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  browser=await chromium.launch(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{});
  console.log("Chromium",browser.version());
  for(const width of [320,540])for(const colorScheme of ["light","dark"]){
    const context=await browser.newContext({viewport:{width,height:800},colorScheme,timezoneId:"Asia/Shanghai"});
    try{
      const page=await context.newPage(),errors=[],requests=[];
      page.on("pageerror",err=>errors.push(err.message));
      await page.route("**/*",route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===origin&&req.method()==="GET"&&!url.pathname.startsWith("/api/"))return route.continue();
        requests.push(req.url());return route.abort();
      });
      await page.addInitScript(()=>{
        window.unexpectedWrites=[];
        for(const name of ["setItem","removeItem","clear"])Storage.prototype[name]=function(){window.unexpectedWrites.push(name);throw Error("unexpected storage");};
        indexedDB.open=function(){window.unexpectedWrites.push("indexedDB.open");throw Error("unexpected IndexedDB");};
        window.__TAURI_INTERNALS__={invoke:()=>{window.unexpectedWrites.push("IPC");throw Error("unexpected IPC");}};
      });
      for(const alternate of [false,true]){
        const url=origin+"/tests/prototypes/preparation.html"+(alternate?"?case=alternate":"");
        await page.goto(url);
        await page.getByRole("heading",{name:"今天还要准备什么？"}).waitFor();
        assert.match(await page.locator(".summary").innerText(),/4\s*项待准备\s*·\s*3\s*项任务/);
        for(const [title,items] of expected[Number(alternate)]){
          const list=page.getByRole("list",{name:title+" 的待准备事项"});
          assert.deepEqual(await list.getByRole("listitem").allTextContents(),items);
        }
        assert.equal(await page.getByRole("article").count(),3);
        assert.equal(await page.getByRole("checkbox").count(),0);
        assert.equal(await page.locator("main").evaluate(el=>getComputedStyle(el).colorScheme),colorScheme);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        const ax=await page.locator("main").ariaSnapshot();
        for(const group of expected[Number(alternate)])for(const item of group[1])assert.ok(ax.includes(item));
        if(shots&&!alternate)await page.screenshot({path:`${shots}/preparation-${width}-${colorScheme}.png`,fullPage:true});
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(".scope summary").evaluate(el=>document.activeElement===el),true);
        await page.keyboard.press("Enter");
        assert.equal(await page.locator(".scope").getAttribute("open"),"");
        assert.deepEqual(await page.evaluate(()=>window.unexpectedWrites),[]);
        await page.reload();await page.getByRole("heading",{name:"今天还要准备什么？"}).waitFor();
        assert.equal(await page.locator(".scope").getAttribute("open"),null);
        assert.deepEqual(await page.evaluate(()=>window.unexpectedWrites),[]);
        await page.goto(url+(alternate?"&":"?")+"view=rows");
        await page.getByRole("heading",{name:"今日任务（合成对照）"}).waitFor();
        const cards=page.locator("details.row");
        assert.equal(await cards.count(),5);
        assert.equal(await page.locator("details.row[open]").count(),0);
        for(const [title,items] of expected[Number(alternate)]){
          const row=cards.filter({has:page.getByText(title,{exact:true})});
          await row.locator("summary").focus();await page.keyboard.press("Space");
          const list=row.getByRole("list",{name:title+" 的准备清单"});
          const visible=await list.getByRole("listitem").filter({hasText:"待准备"}).allTextContents();
          assert.deepEqual(visible,items.map(item=>"待准备"+item));
        }
        assert.deepEqual(await page.evaluate(()=>window.unexpectedWrites),[]);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        if(shots&&!alternate)await page.screenshot({path:`${shots}/preparation-rows-${width}-${colorScheme}.png`,fullPage:true});
        await page.reload(); await page.getByRole("heading",{name:"今日任务（合成对照）"}).waitFor();
        assert.equal(await page.locator("details.row[open]").count(),0);
        assert.deepEqual(await page.evaluate(()=>window.unexpectedWrites),[]);
      }
      assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
      console.log(`${width}px ${colorScheme}: two synthetic cases, aggregate and row baseline, keyboard, accessibility, layout, refresh, zero writes/external requests passed`);
    }finally{await context.close();}
  }
}finally{await browser?.close();await server.close();}
