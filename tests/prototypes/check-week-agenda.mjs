import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import { weekAgenda } from "./week-agenda.ts";
import { tasks, today, now } from "./week-agenda-fixture.ts";

const before = JSON.stringify(tasks);
const days = weekAgenda(tasks, today, now);
assert.deepEqual(days.map(day => day.date), [
  "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04",
]);
assert.deepEqual(days.map(day => [day.entries.length,day.plannedCount,day.dueCount]),
  [[2,2,1],[0,0,0],[3,1,2],[0,0,0],[2,1,2],[0,0,0],[0,0,0]]);
assert.deepEqual(days[0].entries.map(entry => [entry.task.id,entry.planned,entry.due]), [
  ["minutes",true,true], ["expense",true,false],
]);
assert.deepEqual(days[2].entries.map(entry => [entry.task.id,entry.planned,entry.due,entry.waiting]), [
  ["expense",false,true,false], ["summary",true,false,false], ["reply",false,true,true],
]);
assert.deepEqual(days[4].entries.map(entry => entry.task.id), ["summary","check"]);
assert.equal(days.flatMap(day => day.entries).filter(entry => entry.task.id === "check").length, 1);
assert.equal(days.flatMap(day => day.entries).some(entry => ["ideas","archive","old"].includes(entry.task.id)), false);
assert.equal(JSON.stringify(tasks), before);
assert.equal(weekAgenda([], "2028-02-28", now)[0].date, "2028-02-29");
assert.equal(weekAgenda([], "2027-02-28", now)[0].date, "2027-03-01");
assert.equal(weekAgenda([], "2027-02-30", now).length, 0);
assert.deepEqual(weekAgenda([], "9999-12-30", now).map(day => day.date), ["9999-12-31"]);
assert.deepEqual(weekAgenda([{ ...tasks[3], dueDate:null }], today, now).map(day => day.entries.length), Array(7).fill(0));
assert.equal(weekAgenda(tasks, today, "09:00")[2].entries[2].waiting, true);
assert.equal(weekAgenda(tasks, "2026-12-30", "09:00")[0].entries[2].waiting, true);

// Both forward/back DST transitions are calendar-date increments, not millisecond duration arithmetic.
for (const env of ["America/Los_Angeles", "Europe/Berlin", "Asia/Shanghai"]) {
  const previous = process.env.TZ;
  process.env.TZ = env;
  for (const [start, expected] of [
    ["2027-03-12",["2027-03-13","2027-03-14","2027-03-15","2027-03-16","2027-03-17","2027-03-18","2027-03-19"]],
    ["2027-11-05",["2027-11-06","2027-11-07","2027-11-08","2027-11-09","2027-11-10","2027-11-11","2027-11-12"]],
  ]) assert.deepEqual(weekAgenda([], start, now).map(day => day.date), expected, env);
  if (previous === undefined) delete process.env.TZ;
  else process.env.TZ = previous;
}
console.log("Week agenda domain: fixed synthetic projection, no recurrence expansion, read-only input and date boundaries passed.");

const screenshots = process.env.TODO_SHOTS;
if (screenshots) await mkdir(screenshots, {recursive:true});
const server = await createServer({ server:{ host:"127.0.0.1", port:0, strictPort:false, hmr:false }, logLevel:"error" });
let browser;
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({
    ...(process.env.BROWSER_EXECUTABLE ? {executablePath:process.env.BROWSER_EXECUTABLE} : {}),
  });
  console.log("Chromium", browser.version());
  for (const width of [320,540]) for (const colorScheme of ["light","dark"]) {
    const context = await browser.newContext({viewport:{width,height:844},colorScheme,timezoneId:"Asia/Shanghai"});
    try {
      const page = await context.newPage(), errors=[], requests=[];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        const url = new URL(request.url());
        if (url.origin !== origin || request.method() !== "GET" || url.pathname.startsWith("/api/")) requests.push(request.url());
      });
      await page.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET"
        ? route.continue() : route.abort());
      await page.addInitScript(() => {
        window.unexpectedWrites = [];
        for (const name of ["setItem","removeItem","clear"]) {
          const original = Storage.prototype[name];
          Storage.prototype[name] = function (...args) {
            window.unexpectedWrites.push(name);
            return original.apply(this,args);
          };
        }
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (...args) => {window.unexpectedWrites.push("indexedDB.open"); return open(...args);};
        window.__TAURI_INTERNALS__ = {invoke: () => {window.unexpectedWrites.push("IPC"); throw Error("unexpected IPC");}};
      });
      await page.goto(origin + "/tests/prototypes/week-agenda.html");
      await page.getByRole("heading",{name:"未来 7 天安排"}).waitFor();
      const buttons = page.getByRole("region",{name:"未来七天"}).getByRole("button");
      assert.equal(await buttons.count(),7);
      for (let i=0;i<7;i++) {
        assert.equal(await buttons.nth(i).getAttribute("aria-expanded"),"false");
        assert.match(await buttons.nth(i).innerText(),new RegExp(days[i].date));
        assert.match(await buttons.nth(i).innerText(),new RegExp(days[i].entries.length+" 项"));
      }
      const busy = buttons.nth(2);
      await buttons.first().focus();
      await page.keyboard.press("Enter");
      const firstList = page.getByRole("list",{name:"2026-12-29 的事项"});
      assert.equal(await firstList.getByRole("listitem").count(),2);
      const sameDay = firstList.getByRole("listitem").filter({hasText:"整理会议纪要"});
      assert.match(await sameDay.innerText(),/计划/);
      assert.match(await sameDay.innerText(),/截止/);
      // All day headers remain independently keyboard reachable.
      await page.keyboard.press("Tab");
      assert.equal(await buttons.nth(1).evaluate(el => document.activeElement === el),true);
      await page.keyboard.press("Space");
      await page.getByText("这一天暂无已有计划或截止事项。",{exact:true}).first().waitFor({state:"visible"});
      assert.equal(await buttons.first().getAttribute("aria-expanded"),"false");
      await busy.click();
      const list = page.getByRole("list",{name:"2026-12-31 的事项"});
      assert.equal(await list.getByRole("listitem").count(),3);
      await list.getByText("核对报销资料",{exact:true}).waitFor();
      await list.getByText("提交季度总结",{exact:true}).waitFor();
      await list.getByText("回复合作方",{exact:true}).waitFor();
      await list.getByText("跟进中 · 2026-12-31 09:00",{exact:true}).waitFor();
      assert.equal(await busy.getAttribute("aria-expanded"),"true");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
      assert.equal(await page.locator("main").evaluate(el => getComputedStyle(el).colorScheme),colorScheme);
      if (screenshots) await page.screenshot({path:`${screenshots}/week-${width}-${colorScheme}-expanded.png`,fullPage:true});
      await busy.click();
      assert.equal(await busy.getAttribute("aria-expanded"),"false");
      if (screenshots) await page.screenshot({path:`${screenshots}/week-${width}-${colorScheme}-overview.png`,fullPage:true});
      await buttons.nth(4).click();
      assert.equal(await page.getByRole("list",{name:"2027-01-02 的事项"}).getByRole("listitem").count(),2);
      assert.deepEqual(await page.evaluate(() => window.unexpectedWrites),[]);
      await page.reload();
      await page.getByRole("heading",{name:"未来 7 天安排"}).waitFor();
      for (let i=0;i<7;i++) assert.equal(await buttons.nth(i).getAttribute("aria-expanded"),"false");
      assert.deepEqual(await page.evaluate(() => window.unexpectedWrites),[]);
      assert.deepEqual(errors,[]);
      assert.deepEqual(requests,[]);
      console.log(`${width}px ${colorScheme}: 7 calendar days, same-day dual badges, busiest list, keyboard, empty day, refresh, zero writes and external requests passed.`);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await server.close();
}
