// Exercise the real popup and field logic with synthetic Chrome APIs and
// network-free pages. No desktop clipboard, extension install or account needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { fillField, parseDraft } from "../prefill.js";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const manifest = JSON.parse(read("manifest.json"));
assert.deepEqual(manifest.permissions.sort(), ["activeTab", "scripting"]);
assert.equal(manifest.host_permissions, undefined);
assert.equal(manifest.content_scripts, undefined);

const url = "https://example.org/weekly?team=1#report";
const payload = { type: "todo-list.prefill.v1", url, field: "周报", text: 'A\n"B"' };
const raw = JSON.stringify(payload);
const draft = parseDraft(raw);
assert.deepEqual(draft, { url, field: "周报", text: payload.text });
assert.equal(parseDraft("{"), null);
for (const invalid of [
  { type: "v2" }, { unknown: 1 }, { field: "" }, { field: "a b" }, { field: "a".repeat(129) },
  { url: "https://person@example.org/" }, { url: "javascript:void(0)" }, { url: "http://example.org/" },
  { text: false }, { text: "x".repeat(2001) }, { text: " " },
]) assert.equal(parseDraft(JSON.stringify({ ...payload, ...invalid })), null);

const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
try {
  const context = await browser.newContext();
  await context.route("**/*", route => {
    const address = new URL(route.request().url());
    if (address.hostname === "example.org") return route.fulfill({ contentType: "text/html", body: "<html lang='zh-CN'></html>" });
    const file = address.pathname.slice(1);
    if (address.hostname === "popup.example" && ["popup.html", "popup.js", "prefill.js"].includes(file)) {
      return route.fulfill({ contentType: file.endsWith(".js") ? "text/javascript" : "text/html", body: read(file) });
    }
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(url);
  const field = page.locator("input,textarea").first();
  for (const body of [
    '<textarea name="周报" readonly></textarea>', '<input name="周报" type="password">',
    '<input name="周报" disabled>', '<textarea id="周报" hidden></textarea>',
    '<textarea id="周报" maxlength="1"></textarea>', '<input id="周报" autocomplete="one-time-code">',
    '<input id="周报"><textarea name="周报"></textarea>',
  ]) {
    await page.setContent(body);
    const feedback = await page.evaluate(fillField, { ...draft, text: "禁止写入" });
    assert.doesNotMatch(feedback, /已预填/);
    assert.equal(await field.inputValue(), "");
  }
  await page.setContent('<input id="周报">');
  assert.match(await page.evaluate(fillField, draft), /单行/);
  assert.match(await page.evaluate(fillField, { ...draft, text: "测试" }), /已预填/);
  assert.equal(await field.inputValue(), "测试");
  assert.match(await page.evaluate(fillField, draft), /未覆盖/);
  assert.equal(await field.inputValue(), "测试");
  await page.setContent('<form><textarea name="周报"></textarea></form>');
  await page.evaluate(() => {
    window.events = [];
    for (const name of ["input", "submit"]) {
      document.addEventListener(name, e => { e.preventDefault(); window.events.push(name); });
    }
  });
  const popup = await context.newPage();
  popup.setDefaultTimeout(3500);
  let selected = url + "-other";
  let calls = 0;
  await popup.exposeFunction("activeTab", () => [{ id: 21, url: selected }]);
  await popup.exposeFunction("runScript", async (id, name, args) => {
    assert.equal(id, 21);
    assert.equal(name, fillField.name);
    calls++;
    return [{ result: await page.evaluate(fillField, args[0]) }];
  });
  await popup.addInitScript(() => {
    window.chrome ??= {};
    chrome.tabs = { query: () => window.activeTab() };
    chrome.scripting = { executeScript: request => window.runScript(request.target.tabId, request.func.name, request.args) };
  });
  await popup.goto("https://popup.example/" + manifest.action.default_popup);
  const paste = popup.locator("#source");
  const confirm = popup.locator("#fill");
  await paste.fill("<b>无效</b>");
  assert.equal(await confirm.isVisible(), false);
  await paste.fill(raw);
  assert.equal(await popup.locator("#value").textContent(), draft.text);
  assert.equal(await field.inputValue(), "");
  await confirm.click();
  await popup.getByText(/不一致/).waitFor();
  assert.equal(calls, 0);
  selected = url;
  await page.evaluate(() => { location.hash = "changed"; });
  await popup.locator("#reset").click();
  await paste.fill(raw);
  await confirm.click();
  await popup.getByText(/页面已切换/).waitFor();
  assert.equal(await field.inputValue(), "");
  await page.evaluate(() => { location.hash = "report"; });
  await popup.locator("#reset").click();
  await paste.fill(raw);
  await confirm.click();
  await popup.getByText(/已预填/).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  assert.equal(await field.inputValue(), draft.text);
  assert.deepEqual(await page.evaluate(() => window.events), ["input"]);
  console.log("Chrome 预填扩展通过模拟权限、草稿、页面切换、字段保护及确认交互测试。");
} finally {
  await browser.close();
}
