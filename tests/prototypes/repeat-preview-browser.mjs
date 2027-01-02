import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({server:{host:"127.0.0.1",port:0,strictPort:false},logLevel:"error"});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const executablePath = process.env.BROWSER_EXECUTABLE || process.env.TODO_CHROMIUM || undefined;
  browser = await chromium.launch({executablePath});
  const screenshots = process.env.TODO_REPEAT_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots,{recursive:true});
  const sizes = [{width:320,height:740},{width:540,height:660}];
  for (const viewport of sizes) for (const theme of ["light","dark"]) {
    const context = await browser.newContext({viewport,colorScheme:theme,timezoneId: "America/Los_Angeles"});
    try {
      const external = [], pageErrors = [];
      await context.route("**/*", async route => {
        if (!route.request().url().startsWith(base) || route.request().method() !== "GET" || new URL(route.request().url()).pathname.startsWith("/api/")) {
          external.push(route.request().url());
          await route.abort();
        } else await route.continue();
      });
      await context.addInitScript(() => {
        window.previewEffects = [];
        function denied(kind) {
          window.previewEffects.push(kind);
          throw new Error("Prototype forbidden: " + kind);
        }
        window.__TAURI_INTERNALS__={invoke:()=>denied("IPC")};
        Storage.prototype.setItem=()=>denied("storage");
        Storage.prototype.removeItem=()=>denied("storage");
        Storage.prototype.clear=()=>denied("storage");
        IDBFactory.prototype.open=()=>denied("indexedDB");
        CacheStorage.prototype.open=()=>denied("cache");
      });
      const page = await context.newPage();
      page.on("pageerror", err=>pageErrors.push(err.message));
      const path = "tests/prototypes/repeat-preview.html?theme="+theme;
      await page.goto(base+path);
      const due = page.getByLabel("本次截止日期");
      const completed = page.getByLabel("假设完成日期");
      const kind = page.getByRole("combobox", {name:"重复",exact:true});
      const selectKind = async value => {
        await kind.click();
        await page.locator(`[role="option"][data-value="${value}"]`).click();
      };
      const next = page.getByRole("region",{name:"预计日期"});
      const values = async expected => {
        assert.deepEqual(await next.locator("time").allTextContents(), expected);
      };
      const checkNoWrites = async () => assert.deepEqual(await page.evaluate(()=>({
        effects: window.previewEffects, local: localStorage.length, session: sessionStorage.length
      })),{effects:[],local:0,session:0});

      await next.getByText("2027-02-28",{exact:true}).waitFor();
      await values(["2027-02-28","2027-03-31","2027-04-30"]);
      assert.equal(await page.getByText("只是预计日期，不变更本次截止，也不会创建任务或提醒。").count(),1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),viewport.width);
      await checkNoWrites();
      if (screenshots) await page.screenshot({path:join(screenshots,`repeat-${viewport.width}-${theme}.png`),fullPage:true});

      await page.getByLabel("每月几号").fill("32");
      await values([]);
      await next.getByRole("status").waitFor();
      await page.getByLabel("每月几号").fill("31");
      await values(["2027-02-28","2027-03-31","2027-04-30"]);
      await due.fill("2027-02-290");
      assert.equal(await due.inputValue(),"2027-02-290","invalid text must not silently truncate");
      await values([]);
      await next.getByRole("status").waitFor();
      assert.equal(await due.getAttribute("aria-invalid"),"true");
      await due.fill("2028-01-31");
      await completed.fill("2028-01-31");
      await values(["2028-02-29","2028-03-31","2028-04-30"]);
      await selectKind("monthEnd");
      await values(["2028-02-29","2028-03-31","2028-04-30"]);

      await due.fill("2026-12-25");
      await completed.fill("2026-12-25");
      await selectKind("workdays");
      await values(["2026-12-28","2026-12-29","2026-12-30"]);
      await selectKind("daily");
      await values(["2026-12-26","2026-12-27","2026-12-28"]);
      await due.fill("2026-12-24");
      await completed.fill("2026-12-26");
      await selectKind("weekly");
      const sunday=page.getByRole("button",{name:"周日",exact:true});
      const tuesday=page.getByRole("button",{name:"周二",exact:true});
      await sunday.focus();
      await sunday.press("Space");
      await tuesday.click();
      assert.equal(await sunday.getAttribute("aria-pressed"),"true");
      await values(["2026-12-27","2026-12-29","2026-12-31"]);

      await due.fill("2026-12-29");
      await completed.fill("2026-12-31");
      await selectKind("interval");
      await page.getByLabel("间隔天数").fill("3");
      await values(["2027-01-01","2027-01-04","2027-01-07"]);
      await due.fill("2026-12-28");
      await completed.fill("2027-01-03");
      await values(["2027-01-03","2027-01-06","2027-01-09"]);

      await due.fill("2026-12-29");
      await completed.fill("2026-12-31");
      await selectKind("afterCompletion");
      await page.getByLabel("间隔天数").fill("3");
      await values(["2027-01-03","2027-01-06","2027-01-09"]);
      await due.fill("2027-01-10");
      await completed.fill("2027-01-01");
      await values(["2027-01-04","2027-01-07","2027-01-10"]);
      await page.getByLabel("间隔天数").fill("366");
      await values([]);
      await next.getByRole("status").waitFor();
      await page.getByLabel("间隔天数").fill("3");
      await values(["2027-01-04","2027-01-07","2027-01-10"]);

      await due.fill("2026-12-29");
      await completed.fill("2026-12-31");
      await selectKind("interval");
      await page.getByLabel("间隔天数").fill("3");
      await page.getByLabel("结束日期").fill("2027-01-01");
      await values(["2027-01-01"]);
      await next.getByText("此后已无下一次日期。",{exact:true}).waitFor();
      await page.getByLabel("结束日期").fill("2026-12-27");
      await values([]);
      await next.getByRole("status").waitFor();
      await page.getByLabel("结束日期").fill("2026-12-29");
      await values([]);
      await next.getByText("没有下一次日期", {exact:false}).waitFor();
      await page.getByLabel("结束日期").fill("");
      await due.fill("9999-12-31");
      await completed.fill("9999-12-31");
      await values([]);
      await next.getByText("没有下一次日期", {exact:false}).waitFor();
      await page.getByRole("button",{name:"停止重复"}).click();
      await next.getByText("未设置重复规则，无预计日期。",{exact:true}).waitFor();
      await completed.fill("");
      await next.getByRole("status").waitFor();
      const reset=page.getByRole("button",{name:"重置合成示例"});
      await reset.focus();
      await reset.press("Enter");
      await values(["2027-02-28","2027-03-31","2027-04-30"]);
      await due.fill("2028-01-31");
      await completed.fill("2028-01-31");
      await values(["2028-02-29","2028-03-31","2028-04-30"]);
      await checkNoWrites();
      await page.reload();
      await next.getByText("2027-02-28",{exact:true}).waitFor();
      await values(["2027-02-28","2027-03-31","2027-04-30"]);
      assert.equal(await due.inputValue(),"2027-01-31");
      await checkNoWrites();
      assert.deepEqual(external,[]);
      assert.deepEqual(pageErrors,[]);
      console.log(`repeat prototype ${viewport.width}px ${theme} (Chromium ${browser.version()}): actual-entrypoint controls, rule/date cases, keyboard, refresh, no side effects passed`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
