import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const expression = readFileSync(new URL("../src-tauri/src/feishu/document_page.js", import.meta.url), "utf8");
const wiki = "https://fixture.feishu.cn/wiki/Test_1";
const docx = "https://fixture.feishu.cn/docx/Test-2";
const title = "合成周报 - 飞书云文档";
const editor = (body, attributes = "") => '<div data-document-body role="document" contenteditable="true" ' + attributes + '>' + body + '</div>';
const section = '<h2>研发</h2><p>原文</p><h3>子标题</h3><p>进度</p><h2>其他</h2><p>保留</p>';
const text = "新进度\r\n\n<b>原样</b> 🎯";
const invalidUrls = [wiki + "?x", wiki + "#end", wiki + "/", wiki + "%2fa", wiki + "a".repeat(128),
  "http://fixture.feishu.cn/docx/a", "https://fixture.feishu.cn.evil.invalid/wiki/a",
  "https://-fixture.feishu.cn/docx/a", "https://fixture.feishu.cn/sheets/a"];

// Use the bundled headless shell only. Even navigations to Feishu-shaped URLs
// are fulfilled locally, with offline mode and no pass-through route.
const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
  const unexpected = [];
  const fixtures = new Set([wiki, docx, ...invalidUrls].map(url => url.split("#")[0]));
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.route("**/*", route => {
    const request = route.request();
    if (request.isNavigationRequest() && fixtures.has(request.url())) {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><html lang=zh-CN></html>" });
    }
    unexpected.push(request.url());
    return route.abort();
  });
  const page = await context.newPage();
  async function render(html = editor(section), url = wiki) {
    await page.goto(url);
    await page.setContent("<!doctype html><title>" + title + "</title>" + html);
    await page.evaluate(() => {
      window.events = [];
      for (const type of ["focusin", "beforeinput", "input", "paste", "click", "selectionchange"]) {
        document.addEventListener(type, e => events.push([type, e.isTrusted]), true);
      }
      Object.defineProperty(navigator, "clipboard", { get() { events.push(["clipboard"]); throw Error(); } });
    });
  }
  async function invoke(args = {}) {
    const payload = { url: page.url(), heading: "", ...args };
    const raw = await page.evaluate("(" + expression + ")(" + JSON.stringify(payload) + ")");
    assert.equal(typeof raw, "string");
    assert.ok(Buffer.byteLength(raw) <= 256 * 1024);
    return JSON.parse(raw);
  }
  const events = () => page.evaluate(() => window.events);
  const state = () => page.evaluate(() => [document.body.innerHTML, document.activeElement.tagName,
    getSelection().rangeCount, getSelection().toString(), window.events]);
  async function reject(args, error) {
    const original = await state();
    assert.deepEqual(await invoke(args), { error });
    assert.deepEqual(await state(), original);
  }
  async function preview(heading = "") {
    const original = await state();
    const result = await invoke({ heading });
    assert.deepEqual(Object.keys(result).sort(), ["stamp", "title"], JSON.stringify(result));
    assert.equal(result.title, title);
    assert.ok(typeof result.stamp === "string" && result.stamp);
    assert.deepEqual(await invoke({ heading }), result);
    assert.deepEqual(await state(), original);
    return result.stamp;
  }
  async function send(heading, text) {
    const expected = await preview(heading);
    assert.deepEqual(await invoke({ heading, expected, text }), { sent: true });
    const log = await events();
    assert.ok(log.some(([type, trusted]) => type === "input" && trusted));
    assert.ok(!log.some(([type]) => ["clipboard", "paste", "click"].includes(type)));
  }
  async function append(heading, value) {
    await send(heading, value);
    assert.deepEqual(await invoke({ heading, verify: value }), { verified: true });
    assert.deepEqual(await invoke({ heading, verify: value }), { error: "UNKNOWN" });
  }

  await render();
  await page.evaluate(() => new Promise(resolve => {
    document.addEventListener("selectionchange", () => resolve(), { once: true });
    getSelection().selectAllChildren(document.querySelector("p"));
  }));
  const selected = await preview();
  assert.equal(await page.evaluate(() => getSelection().toString()), "原文");
  assert.deepEqual(await invoke({ expected: selected, text: "追加" }), { sent: true });
  assert.deepEqual(await invoke({ verify: "追加" }), { verified: true });
  assert.deepEqual(await invoke({ expected: selected, text: "追加" }), { error: "CHANGED" });
  assert.deepEqual(await page.locator("p").allTextContents(), ["原文", "进度", "保留", "追加"]);

  const decoys = '<aside><h2>研发</h2><input type="search" value="搜索">'
    + '<h1 contenteditable>标题</h1><table><tr><td contenteditable>表格</td></tr></table></aside>';
  for (const html of [
    '<div role="document" contenteditable>内容</div>', '<main contenteditable>内容</main>',
    '<article contenteditable>内容</article>', '<div role="document"><p contenteditable><br></p></div>',
    '<article data-document-body="false" contenteditable>内容</article>',
  ]) {
    await render(html);
    await reject({}, "NOT_FOUND");
  }
  for (const surface of [
    '<canvas></canvas>', '<div class="canvas-editor"></div>', '<aside aria-label="批注"></aside>',
    '<div data-annotation-id="1"></div>', '<aside class="comment-panel"></aside>',
    '<div role="textbox" aria-label="评论" contenteditable></div>', '<div contenteditable>评论</div>',
    '<textarea placeholder="添加批注"></textarea>', '<div data-block-type="comment"></div>',
  ]) {
    await render(editor(section) + surface);
    await reject({}, "UNSUPPORTED");
  }
  await render();
  const beforeCanvas = await preview();
  await page.evaluate(() => { document.body.append(document.createElement("canvas")); });
  await reject({ expected: beforeCanvas, text }, "UNSUPPORTED");
  await render(editor(section, 'aria-label="批注"'));
  await reject({}, "UNSUPPORTED");
  await render('<main data-docx-body contenteditable><p>正文提到评论和批注</p></main>');
  await append("", "追加正文");
  assert.deepEqual(await page.locator("p").allTextContents(), ["正文提到评论和批注", "追加正文"]);
  await render(decoys + editor(section));
  const aside = await page.locator("aside").innerHTML();
  await append("研发", text);
  assert.deepEqual(await page.locator('[role="document"] > *').allTextContents(),
    ["研发", "原文", "子标题", "进度", "新进度", "", "<b>原样</b> 🎯", "其他", "保留"]);
  assert.equal(await page.locator("b").count(), 0);
  assert.equal(await page.locator("aside").innerHTML(), aside);

  await render(editor(section), docx);
  await reject({ verify: "保留" }, "UNKNOWN");
  await append("", "保留");
  assert.deepEqual((await page.locator("p").allTextContents()).slice(-2), ["保留", "保留"]);
  for (const content of ["", "<br>", "原文", "<p><br></p>", "<h2>研发</h2>"]) {
    await render(editor(content));
    await append("", "第一行\n第二行");
    assert.equal(await page.locator('[role="document"]').textContent(), content.replace(/<[^>]+>/g, "") + "第一行第二行");
  }
  await render(editor('<h2>研发</h2><p class="editable"><br></p><h2>其他</h2>'));
  await append("研发", "新增");
  assert.deepEqual(await page.locator('[role="document"] > *').allTextContents(), ["研发", "新增", "其他"]);
  for (const mode of ["true", "plaintext-only"]) {
    await render('<main class="page-block-children"><div role="heading" aria-level="2">研发</div>'
      + '<p>旧段落</p><p contenteditable="' + mode + '"><br></p><h1>结束</h1><p>尾段</p></main>');
    await append("研发", " 甲 \n\n乙\n");
    assert.equal(await page.locator("p").last().textContent(), "尾段");
  }
  await render('<div data-document-body><p>原文</p><div contenteditable data-block-type="text"></div></div>');
  await append("", text);

  // Whitespace text nodes are part of the approved body, even if innerHTML
  // would serialize two adjacent nodes exactly like one.
  const independent = '<article data-document-body>  <p>原文</p>  <p contenteditable><br></p>  </article>';
  await render(independent);
  await send("", "追加");
  assert.equal(await page.evaluate(() => {
    const key = Symbol.for("todo.feishu.document.append");
    return key in document || key in window;
  }), false);
  assert.deepEqual(await invoke({ verify: "追加" }), { verified: true });
  assert.deepEqual(await page.locator("article").evaluate(root => [...root.childNodes].map(n => n.textContent)),
    ["  ", "原文", "  ", "追加", "  "]);
  function changeBody({ change, duringInput }) {
    const root = document.querySelector("article");
    const mutate = () => {
      const first = root.firstChild;
      if (change === "extra") root.append("多余文本");
      if (change === "empty") root.append(document.createTextNode(""));
      if (change === "split") first.splitText(1);
      if (change === "edit") first.data = "变动";
      if (change === "swap") {
        const last = root.lastChild;
        root.prepend(last);
        root.append(first);
      }
      if (change === "replace") first.replaceWith(first.cloneNode());
    };
    if (duringInput) root.addEventListener("input", mutate, { once: true });
    else mutate();
  }
  await render(independent);
  const beforeSplit = await preview();
  await page.evaluate(changeBody, { change: "split" });
  await reject({ expected: beforeSplit, text: "追加" }, "CHANGED");

  // Verify synchronously, before the MutationObserver callback can run.
  await render(independent);
  await send("", "追加");
  const verifyArgs = JSON.stringify({ url: wiki, heading: "", verify: "追加" });
  const sameTurn = await page.evaluate('document.querySelector("article").append(document.createTextNode(""));'
    + "(" + expression + ")(" + verifyArgs + ")");
  assert.deepEqual(JSON.parse(sameTurn), { error: "UNKNOWN" });

  for (const change of ["extra", "empty", "split", "edit", "swap", "replace"]) {
    for (const duringInput of [true, false]) {
      await render(independent);
      const expected = await preview();
      if (duringInput) await page.evaluate(changeBody, { change, duringInput });
      const result = await invoke({ expected, text: "追加" });
      assert.deepEqual(result, duringInput ? { error: "UNKNOWN" } : { sent: true }, change);
      if (!duringInput) await page.evaluate(changeBody, { change, duringInput });
      assert.deepEqual(await invoke({ verify: "追加" }), { error: "UNKNOWN" }, change);
    }
  }

  await render(editor("<p>" + "文".repeat(75000) + "</p>"));
  await append("", Array(50).fill("&".repeat(39)).join("\n") + "甲");

  for (const url of invalidUrls) {
    await render(editor(section), url);
    await reject({}, "UNSUPPORTED");
  }
  await render();
  const expected = await preview("研发");
  await reject({ url: docx }, "CHANGED");
  await reject({ heading: "研" }, "NOT_FOUND");
  await reject({ heading: "原文" }, "NOT_FOUND");
  await reject({ heading: " 研发" }, "UNSUPPORTED");
  await reject({ text }, "CHANGED");
  await reject({ expected, text, verify: text }, "CHANGED");
  await reject({ expected, text }, "CHANGED");
  for (const value of [null, 42, " ", "甲\t乙", "甲\u202e", "文".repeat(2001), "行\n".repeat(50)]) {
    await reject({ expected, text: value, heading: "研发" }, "UNWRITABLE");
  }
  await page.locator("p").last().evaluate(el => { el.textContent = "远端修改"; });
  await reject({ heading: "研发", expected, text }, "CHANGED");
  const old = await preview();
  await page.evaluate(() => { document.title = "其他文档"; });
  await reject({ expected: old, text }, "CHANGED");

  for (const [html, error = "UNSUPPORTED", heading = ""] of [
    [decoys, "NOT_FOUND"], ['<div contenteditable>正文？</div>', "NOT_FOUND"],
    [editor(section) + editor(""), "AMBIGUOUS"],
    [editor(section + "<h1>研发</h1>"), "AMBIGUOUS", "研发"],
    [editor('<p contenteditable>嵌套</p>'), "AMBIGUOUS"],
    ...["", "<br hidden>", '<br style="display:none">', '<br contenteditable="false">'].map(blank =>
      [editor("<h2>研发</h2><p>" + blank + "</p><h2>其他</h2>"), "UNSUPPORTED", "研发"]),
    [editor('<p style="font-size:0">不可见</p>')], [editor('<p style="height:0;overflow:hidden">不可见</p>')],
    [editor('<p style="-webkit-user-modify:read-only">只读</p>'), "UNWRITABLE"],
    [editor('<p style="user-select:none">禁选</p>')], [editor(section, 'data-total-count="100"')],
    [editor(section, 'data-type="comment"')], [editor('<p data-block-id="a">已有块</p>')],
    [editor(section, 'aria-readonly="true"'), "UNWRITABLE"],
    [editor(section, "hidden")], [editor(section, "data-virtualized")],
    [editor(section, 'data-block-count="100"')], [editor(section, 'aria-busy="true"')],
    [editor('<p aria-setsize="6">未加载全</p>')], [editor('<p style="display:none">隐藏</p><p>可见</p>')],
    [editor('<div class="virtual-spacer"></div><p>部分</p>')], [editor("<table></table>")],
    [editor('<div role="searchbox"></div>')], [editor('<div data-block-type="title"></div>')],
    [editor('<p><span>内嵌</span></p>')], [editor("<canvas></canvas>")],
    [editor("<p>" + "文".repeat(90000) + "</p>")], [editor("<p>" + "文".repeat(80000) + "</p>")],
    ['<div data-document-body role="document"><p contenteditable><br></p><p contenteditable><br></p></div>', "AMBIGUOUS"],
    ['<div data-document-body role="document"><p contenteditable>非空</p></div>', "UNWRITABLE"],
    ['<div data-document-body role="document"><p contenteditable><br></p><p>已存在</p></div>', "UNWRITABLE"],
    ...["comment", "search", "title", "virtual-list"].map(name => ['<div class="' + name + '">' + editor("") + '</div>']),
  ]) {
    await render(html);
    await reject({ heading }, error);
  }

  await render();
  const changing = await preview();
  await page.evaluate(() => {
    document.querySelector("[contenteditable]").onfocus = () => {
      document.querySelector("p").textContent = "协作者修改";
    };
  });
  assert.deepEqual(await invoke({ expected: changing, text }), { error: "CHANGED" });
  assert.deepEqual(await page.locator("p").allTextContents(), ["协作者修改", "进度", "保留"]);
  assert.ok(!(await events()).some(([type]) => type === "input"));

  await render('<input value="未动">' + editor(section));
  const initial = await preview();
  await page.evaluate(() => document.querySelector("[contenteditable]").onfocus = () => document.querySelector("input").select());
  assert.deepEqual(await invoke({ expected: initial, text }), { error: "CHANGED" });
  assert.equal(await page.locator("input").inputValue(), "未动");
  assert.equal(await page.locator('[role="document"]').innerHTML(), section);

  await render();
  const stale = await preview();
  await render();
  await reject({ expected: stale, text }, "CHANGED");
  await send("", text);
  await page.evaluate(() => { performance.now = () => Number.MAX_SAFE_INTEGER; });
  assert.deepEqual(await invoke({ verify: text }), { error: "UNKNOWN" });

  for (const change of ["noop", "revert", "truncate"]) {
    await render();
    const stamp = await preview();
    await page.evaluate(change => {
      const el = document.querySelector("[contenteditable]");
      const original = el.innerHTML;
      if (change === "noop") document.execCommand = () => true;
      else el.addEventListener("input", () => {
        if (change === "revert") el.innerHTML = original;
        else el.lastElementChild.textContent = "省略";
      }, { once: true });
    }, change);
    assert.deepEqual(await invoke({ expected: stamp, text: "保留" }), { error: "UNKNOWN" });
    assert.deepEqual(await invoke({ verify: "保留" }), { error: "UNKNOWN" });
  }
  for (const change of ["remove", "partial", "replace", "previous", "wrong text", "wrong section"]) {
    await render();
    await send("", "保留\n尾行");
    await page.evaluate(change => {
      const el = document.querySelector("[contenteditable]");
      if (change === "remove") el.lastElementChild.remove();
      if (change === "partial") el.lastElementChild.previousSibling.textContent = "保";
      if (change === "replace") el.replaceWith(el.cloneNode(true));
      if (change === "previous") el.firstElementChild.textContent = "其他人";
    }, change);
    assert.deepEqual(await invoke({ heading: change === "wrong section" ? "其他" : "",
      verify: change === "wrong text" ? "尾行" : "保留\n尾行" }), { error: "UNKNOWN" }, change);
  }
  assert.deepEqual(unexpected, []);
  console.log("Feishu document isolated DOM checks passed");
} finally {
  await browser.close();
}
