// Real DOM and popup in synthetic pages, stubbed extension APIs. The headless
// shell has no browser UI, so foreground/background state is fixture input.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const origin = "https://example.org";
const url = origin + "/work";
const base = { id: "a".repeat(32), run: "1".repeat(32), url, target: "", text: "", action: "read", last: true };
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
try {
  const context = await browser.newContext();
  await context.route("**/*", route => {
    const u = new URL(route.request().url());
    if (u.origin === origin) return route.fulfill({ contentType: "text/html", body: "<body></body>" });
    const file = u.pathname.slice(1);
    if (u.hostname === "popup.example" && ["popup.html","popup.js","prefill.js"].includes(file)) {
      return route.fulfill({ contentType: file.endsWith("js") ? "text/javascript" : "text/html", body: read(file) });
    }
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.addScriptTag({ content: read("browser-page.js") });
  await page.evaluate(() => {
    window.foreground = false;
    Object.defineProperty(document, "visibilityState", { get: () => window.foreground ? "visible" : "hidden" });
    document.hasFocus = () => window.foreground;
  });
  const html = content => page.evaluate(body => { document.body.innerHTML = body; }, content);
  const runPage = (params, execute = false) => page.evaluate(
    ([step, perform]) => window.browserTaskPage(step, perform), [{ ...base, ...params }, execute]);
  const toggle = active => page.evaluate(value => { window.foreground = value; }, active);
  await html('<h2>待办概览</h2><p>三项任务</p><span hidden>隐藏</span><textarea>私人内容</textarea><input value="密码">');
  assert.equal((await runPage({})).output, "待办概览\n三项任务");
  assert.equal((await runPage({ target: "待办概览" })).output, "三项任务");
  await html("<p>" + "文".repeat(4500) + "</p>");
  assert.equal((await runPage({})).output.length, 4000);
  await html('<input type="password"><div>登录</div>');
  assert.equal((await runPage({})).state, "login");
  const fill = { action:"fill", target:"摘要", text:"今天的工作" };
  const click = { action:"click", target:"查看更多" };
  const search = { action:"search", text:"要点" };
  for (const content of [
    '<input placeholder="摘要" hidden>', '<input placeholder="摘要" name="token">',
    '<input placeholder="摘要" autocomplete="one-time-code">', '<input placeholder="摘要" disabled>',
    '<input placeholder="摘要" value="已有">', '<input placeholder="摘要"><textarea aria-label="摘要"></textarea>',
  ]) {
    await html(content);
    assert.notEqual((await runPage(fill, true)).state, "ok");
    assert.notEqual(await page.locator("input").first().inputValue(), fill.text);
  }
  for (const data of [
    '<form method=post><input type=search name=q></form>',
    '<form action="https://evil.example/"><input type=search name=q></form>',
    '<form action="/delete"><input type=search name=q></form>',
    '<form><input type=search name=q><input type=search name=q></form>',
  ]) {
    await html(data);
    assert.equal((await runPage(search)).state, "blocked");
  }
  await html('<form action="/results"><input type=hidden name=secret value=hidden><input type=search name=q></form>');
  const query = (await runPage(search)).url;
  assert.equal(query, origin + "/results?q=" + encodeURIComponent(search.text));
  const buttons = [
    '<a href="https://evil.example/">查看更多</a>', '<a href="/logout">查看更多</a>',
    '<button type=submit>查看更多</button>', '<button id="delete">查看更多</button>',
    '<form><button type=button>查看更多</button></form>', '<button>查看更多</button><button>查看更多</button>',
    '<button onclick="window.open()">查看更多</button>', '<a href="/export" download>查看更多</a>',
  ];
  for (const body of buttons) {
    await html(body);
    assert.equal((await runPage(click, true)).state, "blocked", body);
  }
  await html('<button type=button>确认付款</button>');
  assert.equal((await runPage({ action:"click",target:"确认付款" }, true)).state, "blocked");
  await html('<a href="/details">查看更多</a>');
  assert.equal((await runPage(click)).url, origin + "/details");
  await html('<button>查看更多</button><label>摘要<input></label>');
  await page.evaluate(() => {
    window.events = [];
    for (const event of ["focus", "click", "input", "submit"]) document.addEventListener(event, () => events.push(event), true);
  });
  await toggle(true);
  for (const command of [fill, click, {}]) assert.equal((await runPage(command, true)).state, "pause");
  await toggle(false);
  assert.equal((await runPage({ ...fill, url:origin + "/wrong" }, true)).state, "pause");
  for (const command of [fill, click]) assert.equal((await runPage(command)).state, "ready");
  assert.deepEqual(await page.evaluate(() => events), []);
  for (const command of [fill, click]) assert.equal((await runPage(command, true)).state, "ok");
  assert.deepEqual(await page.evaluate(() => events), ["input", "click"]);
  assert.equal(await page.locator("input").inputValue(), fill.text);

  const listeners = {};
  const on = key => ({ addListener: listener => { listeners[key] = listener; } });
  const permissions = new Set();
  const store = { desktopProfileId:"other-setting" };
  const tabs = new Map([[1, { id:1,active:true,windowId:12,url }]]);
  const created = [], closed = [], scripts = [], progress = [];
  let nextId = 2, hook, lost = false, generation = 0;
  const runtime = { id:"local", getURL: name => "chrome-extension://local/" + name, onMessage:on("message") };
  const chrome = {
    runtime,
    action: { setBadgeText: async () => {} },
    permissions: {
      contains: async request => permissions.has(request.origins[0]),
      remove: async request => permissions.delete(request.origins[0]),
    },
    storage: { local: {
      get: async key => ({ [key]:structuredClone(store[key]) }),
      set: async changes => Object.assign(store, structuredClone(changes)),
    } },
    windows: { getLastFocused: async () => ({ id:12,type:"normal",incognito:false }) },
    tabs: {
      onActivated:on("active"),onRemoved:on("remove"),onDetached:on("detach"),
      create:async props => {
        assert.equal(props.active, false);
        assert.equal(props.windowId, 12);
        const tab = { ...props,id:nextId++,status:"complete",groupId:-1 };
        tabs.set(tab.id, tab);
        created.push(tab);
        return { ...tab };
      },
      get: async id => ({ ...tabs.get(id) }),
      group: async ({tabIds:[id],groupId=77}) => { tabs.get(id).groupId = groupId; return groupId; },
      remove: async id => { assert.notEqual(id, 1); closed.push(id); tabs.delete(id); listeners.remove(id); },
    },
    tabGroups: { update:async (id,options) => { assert.equal(id,77);assert.equal(options.title,"Todo List"); } },
    scripting: {
      executeScript: async ({target,args,func}) => {
        assert.notEqual(target.tabId, 1);
        const doc = "document-" + target.tabId + "-" + generation;
        if (target.documentIds) assert.equal(target.documentIds[0], doc);
        if (func.name !== "browserTaskPage") return [{ frameId:0,documentId:doc,result:true }];
        const [cmd,perform] = args;
        scripts.push({ cmd,perform,tabId:target.tabId });
        if (perform) assert.equal(target.documentIds?.[0], doc);
        if (hook) await hook(target);
        if (lost && perform) throw Error("no receipt");
        if (cmd.url !== url) return [{frameId:0,documentId:doc,result:{state:"ok",output:"查询结果"}}];
        return [{ frameId:0,documentId:doc,result:await runPage({ ...cmd },perform) }];
      },
    },
  };
  const worker = { chrome,URL,URLSearchParams,TextEncoder,setTimeout };
  worker.importScripts = file => runInNewContext(read(file),worker);
  runInNewContext(read("browser-task.js"), worker);
  const run = (job = {}, signal = AbortSignal.timeout(15000)) =>
    worker.runBrowserTask({ ...base,...job },signal,text=>progress.push(text));
  const send = (type, options = {}) => new Promise(resolve => listeners.message(
    { channel:"website",type,id:base.id,origin,...options }, { id:runtime.id,url:runtime.getURL("popup.html") }, resolve));
  const status = () => send("status");
  const until = async fn => {
    for (let i=0; i<100; i++) { if (await fn()) return; await wait(40); }
    throw Error("unexpected task state " + JSON.stringify(await status()));
  };
  const phase = name => until(async () => (await status()).task?.phase === name);
  assert.equal(listeners.message({ channel:"website",type:"status" }, { id:"local",url }, () => assert.fail()), undefined);
  for (const invalid of [{url:"https://127.0.0.1/"},{url:"https://intranet/"},{url:"https://test.local/"},{url:"http://example.org/"},
    {url:url+"?token=private"},{url:url+"?action=delete"},{url:url+"?q=ghp_abc"},{url:url+"#/logout"},
    {url:url+"/%70ay"},{url:url+"?ticket=one"},{url:"https://app.onion/"},{url:"https://app.arpa/"},
    {url:url+"?do=%72emove"},{url:url+"?access_token=x"},{action:"click",target:"提交"},
    {url:"https://user:pass@example.org/"},{action:"script"},{...fill,target:""},{...fill,text:"密码"}])
    assert.equal((await run(invalid)).status,"blocked");
  await html("<p>联调记录</p>");
  const once = run();
  await phase("permission");
  assert.equal(created.length, 0);
  assert.equal(await send("grant",{mode:"once",id:"stale"}),false);
  assert.equal(await send("grant",{mode:"once"}),false);
  assert.equal((await run()).status,"blocked");

  const popup = await context.newPage();
  await popup.setViewportSize({width:352,height:600});
  popup.setDefaultTimeout(3500);
  await popup.exposeFunction("workerMessage", cmd => send(cmd.type,cmd));
  await popup.exposeFunction("requestScope", ({origins}) => {
    assert.deepEqual(origins,[origin + "/*"]);
    permissions.add(origins[0]);
    return true;
  });
  await popup.addInitScript(() => {
    window.chrome ??= {};
    chrome.runtime = { getManifest:() => ({optional_host_permissions:["https://*/*"]}),sendMessage:window.workerMessage };
    chrome.permissions = { request:window.requestScope };
  });
  await popup.goto("https://popup.example/popup.html");
  const button = name => popup.getByRole("button",{name,exact:true});
  await button("仅本次").waitFor();
  assert.equal(await popup.locator("#origin").textContent(),origin);
  assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.TODO_SHOTS) await popup.screenshot({path:process.env.TODO_SHOTS+"/browser-task-permission.png",fullPage:true});
  await button("仅本次").click();
  assert.equal((await once).output,"联调记录");
  assert.equal(permissions.size, 0);
  assert.deepEqual(closed,[2]);
  assert.equal(store.desktopProfileId,"other-setting");
  const reading = run();
  await phase("permission");
  await button("始终读取").click();
  assert.equal((await reading).status,"ok");
  assert.equal((await run()).status,"ok");
  assert.equal(store.websiteModes[origin],"read");
  await html('<form action="/results"><input type=search name=q></form>');
  const upgrade = run(search);
  await phase("permission");
  assert.equal(await send("grant",{mode:"once"}),true);
  assert.equal((await upgrade).status,"ok");
  assert.equal(store.websiteModes[origin],"read");
  assert.ok(permissions.has(origin+"/*"));

  await html('<label>摘要<input></label>');
  const writing = run(fill);
  await phase("permission");
  assert.ok(!JSON.stringify(await status()).includes(fill.text));
  await button("读取及操作").click();
  assert.equal((await writing).status,"ok");
  assert.equal(store.websiteModes[origin],"operate");
  assert.equal(await page.locator("input").inputValue(),fill.text);
  assert.ok(!closed.includes(created.at(-1).id));
  await html('<form action="/results"><input type=search name=q></form>');
  assert.equal((await run(search)).output,"查询结果");
  assert.equal(created.at(-1).url,query);
  assert.ok(closed.includes(created.at(-1).id));
  assert.ok(closed.includes(created.at(-2).id));

  await html("<p>原始页面</p>");
  const before = created.length;
  assert.equal((await run({last:false})).status,"ok");
  const own = created.at(-1);
  own.active = true;
  listeners.active({tabId:own.id});
  const pending = run();
  await phase("paused");
  assert.equal(await send("resume"),false);
  own.active = false;
  assert.equal(await send("resume"),true);
  assert.equal((await pending).status,"ok");
  assert.equal(created.length,before+1);
  assert.ok(!closed.includes(own.id));
  await html('<label>摘要<input></label>');
  hook = async target => {
    hook = undefined;
    listeners.active({tabId:target.tabId});
  };
  const pause = run(fill);
  await phase("paused");
  assert.equal(await page.locator("input").inputValue(),"");
  assert.equal(await send("cancel"),true);
  assert.equal((await pause).status,"blocked");
  await html('<input type=password>');
  const login = run();
  await phase("paused");
  await html("<p>已手动登录</p>");
  generation++;
  assert.equal(await send("resume"),true);
  assert.equal((await login).output,"已手动登录");
  // Pausing inside an in-flight preflight invalidates the response. No
  // mutation can follow until a new preflight after an explicit resume.
  hook = async () => { hook = undefined; assert.equal(await send("pause"),true); };
  const manual = run();
  await phase("paused");
  const held = scripts.length;
  await wait(250);
  assert.equal(scripts.length,held);
  assert.equal(await send("resume"),true);
  assert.equal((await manual).status,"ok");
  const cancellation = new AbortController();
  hook = async () => { hook = undefined; cancellation.abort(); };
  const aborted = await run({}, cancellation.signal);
  assert.equal(aborted.status,"blocked");
  await html('<input placeholder="摘要">');
  for (const at of [1, 2]) {
    let verifies = 0;
    const revoked = new AbortController();
    const seen = created.length;
    const result = await worker.runBrowserTask({ ...base,...fill }, revoked.signal, undefined,
      async () => { if (++verifies === at) revoked.abort(); });
    assert.equal(result.status,"blocked");
    assert.equal(verifies,at);
    assert.equal(created.length,seen + at - 1);
    assert.equal(await page.locator("input").inputValue(),"");
  }
  const start = scripts.length;
  lost = true;
  assert.equal((await run(fill)).status,"unknown");
  assert.equal(scripts.slice(start).filter(s => s.perform).length,1);
  lost = false;
  permissions.clear(); // Revoked outside the extension in Chrome settings.
  await html("<p>仅本次</p>");
  const stale = run();
  await phase("permission");
  assert.equal(store.websiteModes[origin],undefined);
  permissions.add(origin+"/*");
  assert.equal(await send("grant",{mode:"once"}),true);
  assert.equal((await stale).status,"ok");
  assert.ok(!permissions.size && !store.websiteModes[origin]);
  const restored = run();
  await phase("permission");
  permissions.add(origin+"/*");
  assert.equal(await send("grant",{mode:"operate"}),true);
  assert.equal((await restored).status,"ok");
  await popup.getByText("管理站点权限").click();
  await button("撤销").click();
  await until(() => permissions.size === 0);
  const denied = run();
  await phase("permission");
  await button("禁止").click();
  assert.equal((await denied).status,"blocked");
  const count = created.length;
  assert.equal((await run()).status,"blocked");
  assert.equal(created.length,count);
  assert.equal(permissions.size,0);
  assert.ok(!progress.join(" ").includes("今天的工作"));
  assert.ok(!progress.join(" ").includes("联调记录"));
  assert.ok(tabs.get(1).active);
  console.log("PASS Chrome task worker, scoped grants, takeover, verified reads, safe search, click and fill, cleanup and uncertain delivery");
} finally { await browser.close(); }
