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
          event.preventDefault();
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
  await gridCases({ page, render, invoke, form, request, writes, before });
  console.log("Chrome 本地合成表格通过定位、分区、下拉、空行保护、单次填写与回读验证。");
} finally {
  await browser.close();
}
