import { canvasCases } from "./canvas-sheet.mjs";
import { gridCases } from "./chrome-grid.mjs";
// Run the same fixed expression used by Chrome in an isolated local fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const expression = readFileSync(new URL("../src-tauri/src/feishu/chrome_page.js", import.meta.url), "utf8").trim();
const url = "https://report.invalid/wiki/current";
const title = "20270103-周报";
const request = {
  url, title, heading: "成员甲",
  headers: ["项目", "阶段", "说明", "日期"], sections: ["本周工作", "下周计划"],
};
const option = '<option value="in-progress">进行中</option>';
const fields = `<td><input></td><td><select><option value="">请选择</option>${option}</select></td>
  <td contenteditable="true"><br></td><td><textarea></textarea></td>`;
const form = `<h2>成员甲</h2><form><table id="weekly">
  <thead><tr><th></th><th>项目</th><th>阶段</th><th>说明</th><th>日期</th></tr></thead>
  <tbody>
    <tr><th rowspan="2">本周工作</th><td>旧项目</td><td>已完成</td><td>保持原样</td><td></td></tr>
    <tr>${fields}</tr>
    <tr><td>下周计划</td>${fields}</tr>
  </tbody></table><button>提交</button></form>`;
const writes = [
  { index: 2, cells: ["项目甲", "进行中", "<b>按文字写入</b>", "2026-12-29"] },
  { index: 3, cells: ["项目乙", "", "复查", ""] },
];
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
try {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html", body: "<!doctype html><html lang=zh-CN></html>" })
    : route.abort());
  const page = await context.newPage();
  await page.goto(url);
  async function render(body = form, name = title + " - 飞书云文档") {
    await page.setContent(`<!doctype html><title>${name}</title><main>${body}</main>`);
    await page.evaluate(() => {
      window.events = [];
      for (const type of ["input", "change", "click", "focusin", "submit"]) {
        document.addEventListener(type, event => {
          // Let the bundled script itself prevent catalogue navigation.
          if (type !== "click") event.preventDefault();
          window.events.push(type);
        });
      }
    });
  }
  const invoke = async (args = {}) => JSON.parse(await page.evaluate(`(${expression})(${JSON.stringify({ ...request, ...args })})`));
  const events = () => page.evaluate(() => window.events);
  const first = page.locator("input").first();
  const noWrite = async (args, error) => {
    assert.deepEqual(await invoke(args), { error });
    assert.deepEqual(await events(), []);
  };

  await render(form + "<h2>其他成员</h2><table><tr><td>另一个表</td></tr></table>");
  const before = await invoke();
  assert.equal(before.title, title);
  assert.deepEqual(before.cells, [
    ["", ...request.headers],
    ["本周工作", "旧项目", "已完成", "保持原样", ""],
    ["", "", "", "", ""],
    ["下周计划", "", "", "", ""],
  ]);
  assert.deepEqual(before.writable, [0, 1, 2, 3].map(i => [false, ...request.headers.map(() => i > 1)]));
  assert.equal((await invoke()).stamp, before.stamp);
  const expected = before.stamp;
  assert.deepEqual(await invoke({ expected, writes, dryRun: true }), before);
  assert.deepEqual(await invoke(), before);
  await noWrite({ expected, writes: [{ index: 2, cells: ["甲", "未知", "", ""] }], dryRun: true }, "OPTION");
  await noWrite({ expected, writes, dryRun: "true" }, "CHANGED");
  await noWrite({ writes }, "CHANGED");
  await noWrite({ expected: "stale", writes }, "CHANGED");
  for (const invalid of [
    { index: 0, cells: writes[0].cells }, { index: 1, cells: writes[0].cells },
    { index: 2, cells: writes[0].cells }, { index: 4, cells: writes[0].cells },
    { index: 3, cells: ["短行"] }, { index: 3, cells: ["甲", "", "=1+1", ""] },
  ]) await noWrite({ expected, writes: [writes[0], invalid] }, "UNWRITABLE");
  await noWrite({ expected, writes: [writes[0], { index: 3, cells: ["甲", "未知", "", ""] }] }, "OPTION");
  const after = await invoke({ expected, writes });
  assert.deepEqual(after.cells, [before.cells[0], before.cells[1], ["", ...writes[0].cells], ["下周计划", ...writes[1].cells]]);
  assert.deepEqual(await invoke(), after);
  assert.equal(await page.locator("select").first().inputValue(), "in-progress");
  assert.equal(await page.locator("td b").count(), 0);
  assert.deepEqual(await events(), ["input", "change", "input", "input", "input", "input"]);
  assert.deepEqual(await invoke({ expected, writes }), { error: "CHANGED" });
  assert.deepEqual(await invoke({ expected: after.stamp, writes }), { error: "UNWRITABLE" });
  assert.equal((await events()).length, 6);

  const direct = { title: "", heading: "" };
  const bare = form.slice(form.indexOf("<form>"));
  const root = body => '<section class="page-block-children">' + body + '</section>';
  const entry = '<a class="catalogue__item-title" href="#member"><span class="text">\u200b成员甲</span></a>';
  const block = '<div data-block-type="heading3" data-block-id="member"><h3>\u200b成员甲\u200b</h3></div>';
  const sheet = body => '<div data-block-type="sheet">' + body + '</div>';
  const seek = { catalogue: "seek" };
  const wait = { catalogue: "wait" };
  const watermark = String.fromCodePoint(8204, 8205, 8289, 8290, 8236, 8291, 8203, 65279);
  const pageName = title + " - 飞书云文档";
  await render(root(form), watermark + pageName);
  const marked = await invoke();
  assert.equal(marked.title, title);
  assert.equal((await invoke({ title: "" })).title, pageName);
  assert.equal(JSON.parse(marked.stamp)[0][2], watermark + pageName);
  assert.deepEqual(await invoke({ expected: marked.stamp, writes, dryRun: true }), marked);
  await page.evaluate(name => { document.title = name; }, "\u2060\u2064\u200e" + pageName);
  const changedMark = await invoke();
  assert.equal(changedMark.title, title);
  assert.notEqual(changedMark.stamp, marked.stamp);
  await noWrite({ expected: marked.stamp, writes }, "CHANGED");
  for (const prefix of [watermark, "\u200b", "\ufeff"]) {
    await render(form, prefix + title);
    await noWrite({}, "NOT_FOUND");
    await render(root(form), title + prefix);
    await noWrite({}, "NOT_FOUND");
  }
  await render(root(form) + root(""), watermark + title);
  await noWrite({}, "AMBIGUOUS");
  await render(root(form.replace("成员甲", watermark + "成员甲")), watermark + title);
  await noWrite({}, "NOT_FOUND");
  await render(root(form), title.replace("-", watermark + "-"));
  await noWrite({}, "NOT_FOUND");

  const catalogue = '<ul class="catalogue__scroller" style="overflow:auto;height:100px;padding:0">' +
    '<li class="fixed-size-list-placeholder" style="height:300px"></li></ul>';
  const offset = () => page.locator(".catalogue__scroller").first().evaluate(el => el.scrollTop);
  await render(catalogue + root(""));
  for (const top of [75, 150, 200, 0]) {
    await noWrite(seek, "NOT_FOUND");
    assert.equal(await offset(), top);
  }

  // Replace the virtual row only when native scrolling reveals the next range.
  await render(catalogue + root(""));
  await page.locator(".catalogue__scroller").evaluate((list, { entry, section }) => {
    const row = list.querySelector("li");
    row.innerHTML = entry.replace("成员甲", "成员乙");
    list.addEventListener("scroll", () => {
      if (list.scrollTop < 75) return;
      row.innerHTML = '<div style="transform:translateY(100px)">' + entry + '</div>';
      row.querySelector("a").addEventListener("click", () => {
        document.querySelector(".page-block-children").innerHTML = section;
      });
    });
  }, { entry, section: block + sheet(bare) });
  for (const top of [0, 75]) {
    if (top) {
      await noWrite(seek, "NOT_FOUND");
      assert.equal(await offset(), top);
      await page.locator(".catalogue__scroller .text").filter({ hasText: request.heading }).waitFor();
    }
    for (const args of [{}, wait, { check: writes }, { expected, writes, dryRun: true },
      { expected, writes }, { expected, select: 2 }]) {
      await noWrite(args, "NOT_FOUND");
      assert.equal(await offset(), top);
    }
    for (const mode of [seek, wait]) {
      for (const extra of [{ expected }, { dryRun: false }, { writes }, { select: 2 }, { check: writes }, { batch: writes }]) {
        await noWrite({ ...mode, ...extra }, "CHANGED");
        assert.equal(await offset(), top);
      }
    }
  }
  assert.deepEqual(await invoke(seek), { error: "CATALOGUE_CLICKED" });
  assert.equal(page.url(), url);
  const mounted = await invoke(wait);
  assert.deepEqual(mounted.cells, before.cells);
  assert.deepEqual(await invoke({ expected: mounted.stamp, writes, dryRun: true }), mounted);
  assert.deepEqual(await events(), ["click"]);
  assert.deepEqual((await invoke({ expected: mounted.stamp, writes })).cells, after.cells);
  assert.equal((await events()).filter(type => type === "click").length, 1);
  assert.equal(await offset(), 75);
  await render(catalogue + catalogue + root(""));
  await noWrite(seek, "AMBIGUOUS");
  assert.equal(await offset(), 0);
  await render(catalogue + root(block + sheet(bare)));
  assert.deepEqual((await invoke(seek)).cells, before.cells);
  assert.equal(await offset(), 0);

  // Hidden tabs can still read a mounted section, but cannot move the page.
  await page.evaluate(() => Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }));
  assert.deepEqual((await invoke(seek)).cells, before.cells);
  await render(catalogue + root(""));
  await noWrite(seek, "NOT_FOUND");
  assert.equal(await offset(), 0);
  await render(entry + root(""));
  await noWrite(seek, "NOT_FOUND");
  await page.evaluate(() => { delete document.visibilityState; });

  // A virtual catalogue may exist before its first link or document root.
  await render(form);
  const outer = await invoke();
  await page.locator("main").evaluate((el, html) => el.insertAdjacentHTML("beforeend", html), catalogue);
  for (const args of [{}, seek, { writes, expected: outer.stamp, dryRun: true }, { writes, expected: outer.stamp }]) {
    await noWrite(args, "NOT_FOUND");
  }

  // A matching form outside the virtualized document must never be targeted.
  await render(form + entry + root("加载中"), watermark + title + " - 飞书");
  await noWrite({}, "NOT_FOUND");
  await noWrite({ writes, expected }, "NOT_FOUND");
  for (const extra of [{ writes, expected }, { writes, expected, dryRun: true },
    { check: writes }, { select: 2 }, { batch: writes }, { heading: "" }]) {
    await noWrite({ ...seek, ...extra }, "CHANGED");
  }
  await page.locator("a.catalogue__item-title").evaluate(anchor => {
    anchor.addEventListener("click", () => {
      document.querySelector(".page-block-children").textContent = "局部加载";
    });
  });
  assert.deepEqual(await invoke(seek), { error: "CATALOGUE_CLICKED" });
  assert.equal(page.url(), url);
  const bodyRoot = page.locator(".page-block-children");
  assert.equal(await bodyRoot.textContent(), "局部加载");
  assert.deepEqual(await invoke(wait), { error: "NOT_FOUND" });
  await bodyRoot.evaluate((root, html) => { root.innerHTML = html; }, block);
  assert.deepEqual(await invoke(wait), { error: "NOT_FOUND" });
  await bodyRoot.evaluate((root, html) => root.insertAdjacentHTML("beforeend", html),
    sheet(bare) + '<div data-block-type="heading3">其他成员</div>' + sheet(bare));
  const loaded = await invoke(wait);
  assert.deepEqual(loaded.cells, before.cells);
  assert.deepEqual(await invoke(seek), loaded);
  assert.deepEqual(await invoke({ writes, expected: loaded.stamp, dryRun: true }), loaded);
  assert.deepEqual(await events(), ["click"]);
  assert.deepEqual((await invoke({ writes, expected: loaded.stamp })).cells, after.cells);
  assert.equal(await first.inputValue(), "");
  assert.equal(await bodyRoot.locator("input").first().inputValue(), "项目甲");
  assert.equal(await bodyRoot.locator("input").last().inputValue(), "");
  assert.equal((await events()).filter(e => e === "click").length, 1);

  for (const [html, error] of [
    [entry + form, "NOT_FOUND"], [entry + root("") + root(""), "AMBIGUOUS"],
    [entry + entry.replace("\u200b", "") + root(""), "AMBIGUOUS"], [root(entry), "NOT_FOUND"],
    [entry.replace("成员甲", "成员甲乙") + root(""), "NOT_FOUND"],
    [root(block + sheet(bare) + block), "AMBIGUOUS"], [root(block + sheet(bare) + sheet(bare)), "AMBIGUOUS"],
    [root(block.replace("成员甲", "成员\u200b甲") + sheet(bare)), "NOT_FOUND"],
    [root(block + "<p>说明</p>" + sheet(bare)), "NOT_FOUND"],
    [root(block + sheet("") + sheet(bare)), "NOT_FOUND"],
    [root(block + sheet(bare.replace("阶段", "阶段\u200b"))), "UNAVAILABLE"],
  ]) {
    await render(html);
    await noWrite(seek, error);
  }
  for (const attrs of ['href="/wiki/other#member"', 'href="?q=1"', 'href="https://other.invalid/wiki/current"',
    'href="javascript:void(0)"', 'href="#member" download', 'href="#member" target="_blank"',
    'href="#member" aria-disabled="true"', 'href="#member" ping="/track"', ""]) {
    await render(entry.replace('href="#member"', attrs) + root(""));
    await noWrite(seek, "NOT_FOUND");
  }
  await render(entry + root(""), "其他页面");
  await noWrite(seek, "NOT_FOUND");
  await noWrite(wait, "CHANGED");
  await render(entry + root(""));
  await page.locator("a.catalogue__item-title").evaluate(anchor => {
    anchor.addEventListener("click", () => history.replaceState(null, "", "#changed"));
  });
  assert.deepEqual(await invoke(seek), { error: "CHANGED" });
  assert.deepEqual(await invoke(wait), { error: "CHANGED" });
  assert.deepEqual(await events(), ["click"]);
  await page.evaluate(url => history.replaceState(null, "", url), url);
  await render(entry + root(block + sheet(bare)), "\u200b" + title);
  assert.equal((await invoke({ title: "" })).title, title);
  const padded = await invoke();
  await bodyRoot.locator("h3").evaluate(el => { el.textContent = "成员甲"; });
  await noWrite({ expected: padded.stamp, writes }, "CHANGED");
  await first.evaluate(el => el.addEventListener("input", () => {
    document.querySelector("h3").textContent += "\u200b";
  }));
  assert.deepEqual(await invoke({ expected: (await invoke()).stamp, writes }), { error: "CHANGED" });
  assert.deepEqual(await events(), ["input"]);
  assert.equal(await page.locator("select").first().inputValue(), "");

  await render(form.replace("成员甲", "发布清单 (Q1)") + "<h2>归档</h2><table></table>");
  assert.deepEqual((await invoke({ heading: "发布清单 (Q1)" })).cells, before.cells);
  await noWrite({ heading: "发布清单" }, "NOT_FOUND");
  await noWrite(direct, "AMBIGUOUS");
  await render(bare);
  const only = await invoke(direct);
  assert.equal(only.title, title + " - 飞书云文档");
  assert.deepEqual(only.cells, before.cells);
  assert.deepEqual((await invoke({ heading: "" })).cells, before.cells);
  await noWrite({ heading: "缺失" }, "NOT_FOUND");
  await noWrite({ heading: " " }, "UNAVAILABLE");
  await noWrite({ ...direct, expected: "stale", writes }, "CHANGED");
  await noWrite({ ...direct, expected: only.stamp, writes: [{ ...writes[0], index: 1 }] }, "UNWRITABLE");
  const approved = { ...direct, expected: only.stamp, writes };
  assert.deepEqual(await invoke({ ...approved, dryRun: true }), only);
  assert.deepEqual(await events(), []);
  const written = await invoke(approved);
  assert.deepEqual(written.cells, after.cells);
  assert.deepEqual(await invoke(direct), written);
  for (const [body, error] of [
    ["<h2>无表格</h2>", "NOT_FOUND"], [bare + "<canvas></canvas>", "AMBIGUOUS"],
    [bare.replace("阶段", "状态"), "UNAVAILABLE"], [bare.replace("下周计划", "其他"), "UNAVAILABLE"],
  ]) {
    await render(body);
    await noWrite(direct, error);
  }
  await render(bare);
  await first.evaluate(el => el.addEventListener("input", () => {
    document.body.insertAdjacentHTML("beforeend", "<table><tr><td>新增表格</td></tr></table>");
  }));
  assert.deepEqual(await invoke({ ...direct, expected: (await invoke(direct)).stamp, writes }), { error: "AMBIGUOUS" });
  assert.deepEqual(await events(), ["input"]);

  for (const [change, error] of [
    ["duplicate heading", "AMBIGUOUS"], ["second table", "AMBIGUOUS"],
    ["peer section", "NOT_FOUND"], ["replace heading", "CHANGED"], ["replace table", "CHANGED"],
  ]) {
    await render();
    await first.evaluate((el, change) => el.addEventListener("input", () => {
      const label = document.querySelector("h2");
      const table = document.querySelector("table");
      if (change === "duplicate heading") label.after(label.cloneNode(true));
      if (change === "second table") table.after(table.cloneNode(true));
      if (change === "peer section") label.insertAdjacentHTML("afterend", "<h2>归档</h2>");
      if (change === "replace heading") label.replaceWith(label.cloneNode(true));
      if (change === "replace table") {
        // Keep the original connected but outside the selected section.
        const next = document.createElement("h2");
        next.textContent = "归档";
        table.before(table.cloneNode(true), next);
      }
    }), change);
    const expected = (await invoke()).stamp;
    assert.deepEqual(await invoke({ expected, writes }), { error }, change);
    assert.deepEqual(await events(), ["input"], change);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll("select")].every(el => el.value === "")), change);
  }

  await render("<h1>" + title + "</h1>" + form.replace("<th></th>", ""), "文档");
  assert.deepEqual((await invoke()).cells, before.cells);
  await noWrite({ url: url + "#other" }, "CHANGED");
  for (const suffix of ["", " - 飞书"]) {
    await render(form, title + suffix);
    assert.deepEqual((await invoke()).cells, before.cells);
  }
  for (const suffix of [" - 副本", " - 飞书备份", " - 飞书云文档 - 副本"]) {
    await render(form, title + suffix);
    await noWrite({}, "NOT_FOUND");
    await noWrite({ writes, expected }, "CHANGED");
  }
  await render("<h1>" + title + "</h1>" + form, title + " - 飞书备份 - 飞书云文档");
  await noWrite({}, "NOT_FOUND");
  await noWrite({ writes, expected }, "CHANGED");
  const link = `<a href="/wiki/child">${title}</a>`;
  await render(link, "目录");
  assert.deepEqual(await invoke(), { link: "https://report.invalid/wiki/child" });
  await noWrite({ writes, expected }, "CHANGED");
  for (const href of ["https://other.invalid/wiki/child", "/wiki/child?x=1", "/wiki/current", "/sheets/child"]) {
    await render(link.replace("/wiki/child", href), "目录");
    await noWrite({}, "NOT_FOUND");
  }
  await render(link + link, "目录");
  await noWrite({}, "AMBIGUOUS");
  for (const [body, error] of [
    [form + "<h2>成员甲</h2>", "AMBIGUOUS"], [form + "<table></table>", "AMBIGUOUS"],
    ["<h2>成员甲</h2><canvas></canvas>", "CANVAS"], ["<h2>成员甲</h2><iframe></iframe>", "CANVAS"],
    [form.replace("成员甲", "成员乙"), "NOT_FOUND"], [form.replace("本周工作", "未知"), "UNAVAILABLE"],
    [form.replace("rowspan=\"2\"", "rowspan=\"3\""), "UNAVAILABLE"],
    [form.replace("阶段", "别名"), "UNAVAILABLE"], [form.replace("<br>", "<b>富文本</b>"), "UNAVAILABLE"],
    [form.replace("<input>", '<input type="password" value="private">'), "UNWRITABLE"],
    [form.replace(option, '<option value="draft" selected></option>'), "UNWRITABLE"],
    [form.replace("<input>", "<input><input>"), "UNAVAILABLE"],
  ]) {
    await render(body);
    await noWrite({}, error);
  }
  for (const [body, error] of [
    [form.replace("<input>", '<input value="已有草稿">'), "UNWRITABLE"],
    [form.replace("<input>", "<input readonly>"), "UNWRITABLE"],
    [form.replace("<textarea>", "<textarea disabled>"), "UNWRITABLE"],
    [form.replace("<input>", '<input maxlength="2">'), "UNWRITABLE"],
    [form.replace(option, option + option), "OPTION"],
    [form.replace(option, option + option.replace("进行中", "别名")), "OPTION"],
    [form.replace(option, option.replace("<option ", "<option disabled ")), "OPTION"],
  ]) {
    await render(body);
    const read = await invoke();
    assert.ok(read.stamp);
    await noWrite({ writes, expected: read.stamp }, error);
  }
  await render();
  const stamp = (await invoke()).stamp;
  await page.locator("table").evaluate(table => { table.id = "another"; });
  await noWrite({ expected: stamp, writes }, "CHANGED");
  await page.locator("table").evaluate(table => { table.id = "weekly"; table.rows[1].cells[1].textContent = "变化"; });
  await noWrite({ expected: stamp, writes }, "CHANGED");
  await render();
  await first.evaluate(el => el.addEventListener("input", () => {
    document.querySelector("th[rowspan]").textContent = "其他分区";
  }));
  assert.deepEqual(await invoke({ expected: (await invoke()).stamp, writes }), { error: "CHANGED" });
  assert.deepEqual(await events(), ["input"]);
  assert.equal(await page.locator("select").first().inputValue(), "");
  await render();
  await first.evaluate(el => el.addEventListener("input", () => {
    document.querySelector("textarea").value = "恢复草稿";
  }));
  assert.deepEqual(await invoke({ expected: (await invoke()).stamp, writes }), { error: "CHANGED" });
  assert.equal(await page.locator("textarea").first().inputValue(), "恢复草稿");
  assert.equal(await page.locator("input").last().inputValue(), "");
  assert.equal((await events()).filter(e => e === "submit" || e === "click").length, 0);
  // The Rust planner receives the physical table, including column zero.
  // Only a confirmed set/append or an atomic check of an entirely blank row
  // may yield any input events. No weekly date, sections or fixed header order.
  const roster = `<h2>研发项目</h2>
    <table><thead><tr><th>负责人</th><th>进展</th><th>备注</th></tr></thead><tbody>
      <tr><td>陈明</td><td><select><option value="new">待办</option>${option}</select></td>
        <td contenteditable="true">初稿</td></tr>
      <tr><td><input value="张三"></td><td><input value="待处理"></td><td><textarea>已接手</textarea></td></tr>
      <tr><td><input></td><td><select><option value="">请选择</option>${option}</select></td><td><input></td></tr>
    </tbody></table>`;
  const edit = { edit: "set", title: "", heading: "研发项目", headers: undefined, sections: undefined };
  const set = { row: 2, col: 1, before: "待处理", after: "已完成" };
  const commit = (read, writes) => ({ ...edit, expected: read.stamp, writes, dryRun: false });
  await render(roster + "<h2>其他组</h2><table></table>", "计划表");
  const rosterRead = await invoke(edit);
  assert.deepEqual(rosterRead.cells, [
    ["负责人", "进展", "备注"], ["陈明", "待办", "初稿"],
    ["张三", "待处理", "已接手"], ["", "", ""],
  ]);
  assert.deepEqual(rosterRead.writable[1], [false, true, true]);
  const setOne = commit(rosterRead, [set]);
  await noWrite({ ...edit, heading: "" }, "AMBIGUOUS");
  await noWrite({ ...setOne, expected: undefined }, "CHANGED");
  await noWrite({ ...setOne, dryRun: undefined }, "CHANGED");
  await noWrite({ ...setOne, url: url+"#moved" }, "CHANGED");
  await noWrite({ ...setOne, title: "其他页面" }, "UNAVAILABLE");
  for (const change of [{ before: "" }, { row: 0 }, { row: 1, col: 0, before: "陈明" }, { col: 3 }]) {
    await noWrite(commit(rosterRead, [{ ...set, ...change }]), "UNWRITABLE");
  }
  for (const after of ["=1", "＝1", "\u200b=1", "x\ny", " ", "x".repeat(1001)]) {
    await noWrite(commit(rosterRead, [{ ...set, after }]), "TEXT");
  }
  assert.deepEqual(await invoke({ ...setOne, dryRun: true }), rosterRead);
  assert.deepEqual(await events(), []);
  const changed = await invoke(setOne);
  assert.deepEqual(changed.cells[2], ["张三", "已完成", "已接手"]);
  assert.deepEqual(await invoke(edit), changed);
  assert.deepEqual(await invoke(setOne), { error:"CHANGED" });
  assert.deepEqual(await events(), ["input"]);
  const selectOne = commit(changed,[{row:1, col:1, before:"待办", after:"进行中"}]);
  assert.deepEqual((await invoke(selectOne)).cells[1], ["陈明","进行中","初稿"]);
  assert.deepEqual(await events(), ["input", "change"]);

  await render(roster);
  const append = { ...edit, edit:"append", heading:"" };
  const appended = { ...append, expected:(await invoke(append)).stamp, dryRun:false };
  const suffix = { row:1, col:2, before:"初稿", after:"初稿，已确认" };
  await noWrite({ ...appended, writes:[{ ...suffix, after:"已确认" }] }, "UNWRITABLE");
  assert.equal((await invoke({ ...appended, writes:[suffix] })).cells[1][2], suffix.after);
  assert.deepEqual(await events(), ["input"]);

  await render(roster);
  const add = { ...edit, edit:"add" };
  const addRow = { ...add, expected:(await invoke(add)).stamp, dryRun:false };
  const newRow = ["李四", "进行中", "已接手"].map((after,col) => ({ row:3, col, before:"", after }));
  await noWrite({ ...addRow, writes:[{ row:2, col:0, before:"张三", after:"小王" }] }, "UNWRITABLE");
  await noWrite({ ...addRow, writes:[newRow[0],newRow[0]] }, "UNWRITABLE");
  await noWrite({ ...addRow, writes:[newRow[0], { ...newRow[1], after:"不可用选项" }] }, "OPTION");
  assert.deepEqual((await invoke({ ...addRow, writes:newRow })).cells[3], ["李四", "进行中", "已接手"]);
  assert.deepEqual(await events(), ["input", "change", "input"]);

  await render(roster);
  const stale = commit(await invoke(edit),[set]);
  await page.locator("textarea").evaluate(el => { el.value = "其他人的编辑"; });
  await noWrite(stale,"CHANGED");
  await render(roster);
  const addAgain = { ...addRow, expected:(await invoke(add)).stamp, writes:newRow };
  await page.locator("tr").last().locator("input").first().evaluate(el => el.addEventListener("input", () => {
    document.querySelector("textarea").value = "目标已变化";
  }));
  assert.deepEqual(await invoke(addAgain),{ error:"CHANGED" });
  assert.deepEqual(await events(), ["input"]);
  assert.equal(await page.locator("select").last().inputValue(),"");

  for (const [body,error] of [
    [roster + roster,"AMBIGUOUS"],
    [roster.replace("<th>备注","<th>进展"),"AMBIGUOUS"],
    [roster.replace("<table>",'<table aria-rowcount="999">'),"UNAVAILABLE"],
    [roster.replace("<td>陈明",'<td rowspan="2">陈明'),"UNAVAILABLE"],
    [roster.replace("<td>陈明",'<td hidden>陈明'),"UNAVAILABLE"],
    [roster.replace("<td>陈明",'<td data-formula="1">陈明'),"UNAVAILABLE"],
    [roster.replace("<input>",'<input type="password">'),"UNWRITABLE"],
    ["<h2>研发项目</h2><iframe></iframe>","UNAVAILABLE"],
    ["<h2>研发项目</h2><canvas></canvas>","CANVAS"],
  ]) {
    await render(body);
    await noWrite(edit,error);
  }
  await render(root(block.replace("成员甲","研发项目") + roster.slice(roster.indexOf("<table>"))));
  assert.deepEqual((await invoke(edit)).cells,rosterRead.cells);

  await gridCases({ page, render, invoke, form, request, writes, before });
  await canvasCases(page, render, request);
  console.log("Chrome 本地合成表格通过标题定位、单元格修改与追加、空行新增、分区、下拉和回读验证。");
} finally {
  await browser.close();
}
