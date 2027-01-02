// Render the shipped popup and exercise its real worker over fake Chrome APIs.
// All pages are synthetic. Nothing is installed, and no session or clipboard is used.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { chromium } from "playwright";

const asset = name => readFileSync(new URL("../" + name, import.meta.url));
const manifest = JSON.parse(asset("manifest.json"));
const origin = "https://docs.example.org";
const url = origin + "/week?view=summary#plan";
const popupURL = "https://popup.example/popup.html";

function websiteWorker() {
  const local = {}, permissions = new Set(), requests = [], listeners = {};
  const on = key => ({ addListener(fn) { listeners[key] = fn; } });
  const runtime = { id:"fixture", getURL:file => "chrome-extension://fixture/" + file,
    onMessage:on("message"), onStartup:on("startup") };
  let expiry;
  const chrome = {
    runtime, storage: { local: {
      get: async key => ({ [key]:structuredClone(local[key]) }),
      set: async data => Object.assign(local, structuredClone(data)),
    } },
    permissions: {
      onAdded:on("added"), onRemoved:on("removed"),
      contains: async ({origins}) => permissions.has(origins[0]),
      remove: async scope => {
        const removed = permissions.delete(scope.origins[0]);
        if (removed) listeners.removed(scope);
        return removed;
      },
    },
    tabs: { onActivated:on("active"), onRemoved:on("removedTab"), onDetached:on("detach"),
      onMoved:on("move"), onUpdated:on("update") },
  };
  const worker = {
    chrome, URL, URLSearchParams, TextEncoder, crypto,
    // Only advance the real worker's reservation timeout, never the popup's click guard.
    setTimeout(fn, ms) { assert.equal(ms, 120000); return expiry = fn; },
    clearTimeout(fn) { if (fn === expiry) expiry = undefined; },
  };
  worker.importScripts = file => runInNewContext(asset(file).toString(), worker);
  worker.importScripts("browser-task.js");
  return {
    requests, permissions, local,
    expire() { assert.ok(expiry); expiry(); },
    request(scope, allow) {
      requests.push(scope);
      if (!allow) return false;
      permissions.add(scope.origins[0]);
      listeners.added(scope);
      return true;
    },
    send(cmd) {
      return new Promise(resolve => {
        const sender = { id:runtime.id, url:runtime.getURL("popup.html") };
        assert.equal(listeners.message(cmd, sender, resolve), true);
      });
    },
  };
}

const browser = await chromium.launch({ executablePath:process.env.BROWSER_EXECUTABLE || undefined });
try {
  const context = await browser.newContext({ viewport:{width:352,height:600}, serviceWorkers:"block" });
  await context.route("**/*", route => {
    const address = new URL(route.request().url());
    if (address.origin === origin) return route.fulfill({contentType:"text/html",body:"<body></body>"});
    const file = address.pathname.slice(1);
    if (address.origin === new URL(popupURL).origin &&
        ["popup.html", "popup.js", "popup-tools.js", "prefill.js", "icon-32.png"].includes(file)) {
      const contentType = file.endsWith(".js") ? "text/javascript" : file.endsWith(".png") ? "image/png" : "text/html";
      return route.fulfill({contentType, body:asset(file)});
    }
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(url);
  const standalone = await context.newPage();
  await standalone.addInitScript(data => {
    window.chrome ??= {};
    chrome.runtime = {getManifest:() => data};
  }, manifest);
  await standalone.goto(popupURL);
  assert.equal(await standalone.locator("#source").isVisible(), true);
  assert.equal(await standalone.locator("#tools").isVisible(), false, "prefill-only bundles have no task controls");
  await standalone.close();

  const popup = await context.newPage();
  popup.setDefaultTimeout(5000);
  const worker = websiteWorker(), references = [], errors = [], scripts = [], queries = [];
  const tab = {id:21, url};
  let doc = "first", allow = true, receive = true;
  popup.on("pageerror", error => errors.push(error.message));
  await popup.exposeFunction("sendMessage", cmd => {
    if (cmd.channel !== "reference") return worker.send(cmd);
    references.push(cmd);
    return receive;
  });
  await popup.exposeFunction("grant", scope => worker.request(scope, allow));
  await popup.exposeFunction("query", options => { queries.push(options); return [tab]; });
  // Serialize the extension's bundled function into the synthetic page as
  // executeScript does. Pass the fixture URL and user data only as arguments.
  await popup.exposeFunction("runOnPage", async (target, source, args) => {
    scripts.push(target);
    await page.evaluate("window.fixtureScript = (" + source + ")");
    const result = await page.evaluate(args => window.fixtureScript(...args), args);
    return [{frameId:0, documentId:doc, result}];
  });
  await popup.addInitScript(data => {
    window.chrome ??= {};
    chrome.runtime = {getManifest:() => data, sendMessage:window.sendMessage};
    chrome.permissions = {request:window.grant};
    chrome.tabs = {query:window.query};
    chrome.scripting = {executeScript:({target,func,args}) => window.runOnPage(target,func.toString(),args)};
  }, { ...manifest, optional_host_permissions:["https://*/*"] });
  await popup.goto(popupURL);
  const part = id => popup.locator("#" + id);
  const note = (id, pattern) => part(id).filter({hasText:pattern}).waitFor();
  const shot = async name => {
    for (const colorScheme of ["light", "dark"]) {
      await popup.emulateMedia({ colorScheme });
      await popup.evaluate(() => window.scrollTo(0,0));
      const overflow = await popup.evaluate(() => [...document.querySelectorAll("html,body,section,details,button,input,select,textarea")]
        .filter(el => el.getClientRects().length && (el.getBoundingClientRect().right > innerWidth + 1 ||
          el.getBoundingClientRect().left < 0 || (!el.matches("input,textarea") && el.scrollWidth > el.clientWidth + 1)))
        .map(el => el.id || el.tagName));
      assert.deepEqual(overflow, [], name + " " + colorScheme);
      if (process.env.TODO_SHOTS) await popup.screenshot({path:process.env.TODO_SHOTS + "/popup-" + name + "-" + colorScheme + ".png", fullPage:true});
    }
  };
  await part("tools").waitFor();
  assert.equal(await part("build").innerText(), "v" + manifest.version);
  await shot("idle");
  const address = part("site-address"), mode = part("site-mode"), next = part("site-next");
  const reserve = async (site, policy) => {
    const count = worker.requests.length;
    await address.fill(site);
    await mode.selectOption(policy);
    await next.click();
    await part("site-back").waitFor();
    assert.equal(await address.isDisabled(), true);
    assert.equal(await mode.isDisabled(), true);
    assert.equal(await next.innerText(), policy === "deny" ? "确认禁止" : "确认授权");
    assert.equal(worker.requests.length, count, "preview cannot request access");
  };
  const confirm = async () => {
    await popup.waitForFunction(() => !document.getElementById("site-next").disabled);
    await next.click();
    await part("site-back").waitFor({state:"hidden"});
  };
  await part("site-panel").locator("summary").click();
  for (const invalid of ["http://example.org","*.example.org","user@example.org","127.0.0.1","office.local","example.org:3000","example.org?x=1"]) {
    await address.fill(invalid);
    await next.click();
    await note("site-note", /请输入/);
    assert.equal(await address.isEnabled(), true);
  }
  assert.equal(worker.local.websiteHolds, undefined);
  // Attempt a second click in the same render cycle, independent of CI speed.
  await part("site-back").evaluate(back => {
    const observer = new MutationObserver(() => {
      if (back.hidden) return;
      observer.disconnect();
      const button = document.getElementById("site-next");
      window.guarded = button.disabled;
      button.click();
    });
    observer.observe(back, {attributes:true, attributeFilter:["hidden"]});
  });
  await reserve("Docs.Example.org/reports", "read");
  assert.equal(await popup.evaluate(() => window.guarded), true, "quick double-click must stop at preview");
  assert.ok((await part("site-note").innerText()).startsWith(origin + " · 始终读取"));
  await part("site-back").click();
  assert.equal(await address.isEnabled(), true);
  assert.equal(worker.requests.length, 0);
  assert.equal(worker.local.websiteModes[origin], undefined);

  await reserve("docs.example.org", "read");
  await popup.waitForFunction(() => !document.getElementById("site-next").disabled);
  await shot("permission");
  await confirm();
  await note("site-note", /已保存/);
  assert.equal(worker.local.websiteModes[origin], "read");
  assert.deepEqual(worker.requests, [{ origins:[origin + "/*"] }]);
  await reserve(origin, "operate");
  await confirm();
  await note("sites", /读取及操作/);
  assert.equal(worker.local.websiteModes[origin], "operate");
  assert.equal(worker.permissions.size, 1);
  await reserve(origin, "deny");
  await confirm();
  await note("sites", /禁止/);
  assert.equal(worker.local.websiteModes[origin], "deny");
  assert.equal(worker.requests.length, 2, "deny never prompts for access");
  assert.equal(worker.permissions.size, 0);
  assert.deepEqual(queries, [], "opening popup and managing grants cannot read tabs");
  await part("excerpt").locator("summary").click();
  await part("excerpt-page").click();
  await note("excerpt-note", /允许访问/);
  assert.deepEqual(scripts, []);
  await part("source").fill(JSON.stringify({type:"todo-list.prefill.v1", url, field:"summary", text:"预填草稿"}));
  await part("fill").click();
  await note("status", /本站已禁止/);
  assert.deepEqual(scripts, []);
  await part("reset").click();
  await part("sites").getByRole("button", {name:"撤销"}).click();
  await note("sites", /尚未保存/);
  assert.equal(worker.local.websiteModes[origin], undefined);

  allow = false;
  await reserve("denied.example.org", "read");
  await confirm();
  await note("site-note", /未获授权/);
  allow = true;
  await reserve("expired.example.org", "operate");
  worker.expire();
  await confirm();
  await note("site-note", /重新核对/);
  await worker.send({type:"status", channel:"website"});
  assert.equal(worker.permissions.size, 0, "late Chrome grant must be released");
  assert.deepEqual(worker.local.websiteModes, {});
  await part("site-panel").locator("summary").click();

  const html = markup => page.evaluate(value => { document.body.innerHTML = value; }, markup);
  const select = (selector, start, end) => page.evaluate(([selector,start,end]) => {
    const node = document.querySelector(selector).firstChild;
    getSelection().setBaseAndExtent(node, start, node, end);
  }, [selector,start,end]);
  const text = part("excerpt-text");
  const collect = async (kind = "page") => {
    await part("excerpt-" + kind).click();
    await text.waitFor();
  };
  const send = async () => {
    await popup.waitForFunction(() => !document.getElementById("excerpt-send").disabled);
    await part("excerpt-send").click();
  };
  await html('<h2>本周计划</h2><p id="plan">周五核对任务进度</p><p hidden>隐藏</p><p style="opacity:0">透明</p>' +
    '<textarea>私有草稿</textarea><div contenteditable>编辑中</div><span aria-hidden="true">隐藏</span>');
  await select("#plan", 2, 6);
  await collect("selection");
  assert.equal(await text.inputValue(), "核对任务");
  await part("excerpt-clear").click();
  assert.equal(await text.inputValue(), "");
  await collect();
  assert.equal(await text.inputValue(), "本周计划\n周五核对任务进度");
  await shot("excerpt");
  assert.deepEqual(references, []);
  await text.fill("  周五核对任务进度  ");
  await send();
  await note("excerpt-note", /10 分钟/);
  assert.deepEqual(references, [{channel:"reference", origin, text:"周五核对任务进度"}]);
  assert.deepEqual(scripts.at(-1), {tabId:21, documentIds:["first"]});
  assert.equal(await text.inputValue(), "");

  const restricted = [
    '<input type="password"><p>登录</p>', '<input autocomplete="one-time-code"><p>验证</p>',
    "<p>验证码：<b>123456</b></p>", "<p>API key: example</p>", "验证码：<b>123456</b>",
    "<h3>验证码：<b>123456</b></h3>", "<dl><dt>验证码：</dt><dd>123456</dd></dl>",
    "<table><tr><th>验证码：</th><td>123456</td></tr></table>",
    "<p>Verification code: <b>123456</b></p>", "<p>OTP: <em>123456</em></p>",
    "<p>One-time code: <b>123456</b></p>", "<div>验证码</div><div>123456</div>",
  ];
  for (const markup of restricted) {
    // Reset via a normal preview so an old refusal cannot satisfy the next case.
    await html("<p>公开正文</p>");
    await collect();
    await part("excerpt-clear").click();
    await html(markup);
    await part("excerpt-page").click();
    await part("excerpt-note").waitFor();
    assert.match(await part("excerpt-note").innerText(), /没有可引用/, markup);
    assert.equal(await text.isVisible(), false, markup);
  }
  await html("<p>验证码：123456</p>");
  await select("p", 4, 10);
  await part("excerpt-selection").click();
  await note("excerpt-note", /请先.*选择/);
  await html("<p>原文</p>");
  tab.incognito = true;
  const previous = scripts.length;
  await part("excerpt-page").click();
  await note("excerpt-note", /允许访问/);
  assert.equal(scripts.length, previous, "never inject into incognito");
  delete tab.incognito;
  await collect();
  tab.id = 22;
  await send();
  await note("excerpt-note", /原页面已变化/);
  tab.id = 21;
  await collect();
  doc = "replacement";
  await send();
  await note("excerpt-note", /页面已更新|无法核实/);
  assert.equal(references.length, 1);
  await collect();
  receive = false;
  await send();
  await note("excerpt-note", /未确认接收/);
  assert.equal(await text.inputValue(), "原文");
  for (const query of queries) assert.deepEqual(query, {active:true,currentWindow:true});
  assert.ok(scripts.every(target => target.tabId === 21));
  assert.deepEqual(errors, []);
  console.log("PASS Chrome popup website preview, cancel, grants, expiry, excerpts, sensitive fields and light/dark layout");
} finally {
  await browser.close();
}
