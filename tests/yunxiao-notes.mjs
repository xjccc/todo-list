import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, beforeEach, test } from "node:test";
import { chromium } from "playwright";

const source = name => readFileSync(new URL("../src-tauri/src/integrations/" + name, import.meta.url), "utf8");
const inspect = source("yunxiao_page.js");
const note = source("yunxiao_notes.js");
const url = "https://devops.aliyun.com/projex/project/demo/bug/task";
const text = "复测通过 <OK>";
const history = ["成员甲：" + text, "状态变更"];
const fixture = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <main class="workitemDetailWrapper" data-workitem-id="task">
    <h1>TEST-123 验收示例</h1>
    <div><span>工作项类型</span><span>缺陷</span></div>
    <div><span>状态</span><span>处理中</span></div>
    <div><span>计划开始时间</span><input type="date"></div>
    <div><span>计划完成时间</span><input type="date"></div>
    <section class="editor--editor--demo">
      <div class="workitemDetailEditor" style="white-space:pre-wrap">原描述</div>
      <button id="edit">编辑</button>
    </section>
    <div class="workitemComment"><span class="placeHolder" id="comment">点击输入评论</span></div>
    <ul class="globalTimeLineWrap">
      <li>成员甲：<span class="commentContent">复测通过 &lt;OK&gt;</span></li>
      <li>状态变更</li>
    </ul>
  </main></html>`;

// No user profile or network. Only the synthetic detail navigation can succeed.
const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
after(() => browser.close());
const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
await context.routeWebSocket("**/*", socket => socket.close());
await context.route("**/*", route => route.request().isNavigationRequest() && route.request().url() === url
  ? route.fulfill({ contentType: "text/html", body: fixture }) : route.abort());
const page = await context.newPage();
const description = page.locator(".workitemDetailEditor");
const timeline = page.locator(".globalTimeLineWrap");
const events = () => page.evaluate(() => window.events);
const clicks = async () => (await events()).filter(([type]) => type === "click").map(([, id]) => id);

// Use the host's expression and retain the original page snapshot across phases.
const snapshot = async () => JSON.parse(await page.evaluate(`(${inspect}\n)(${JSON.stringify({ url, op: "read" })})`));
let item;
beforeEach(async () => {
  await page.goto(url);
  await page.evaluate(() => {
    window.events = [];
    for (const type of ["click", "input", "paste"]) {
      document.addEventListener(type, e => window.events.push([type, e.target.id]), true);
    }
    const box = document.querySelector(".workitemDetailEditor");
    const edit = document.querySelector("#edit");
    edit.onclick = () => {
      const input = document.createElement("textarea");
      input.value = box.innerText;
      box.replaceChildren(input);
      edit.hidden = true;
      const save = document.createElement("button");
      save.id = "save";
      save.textContent = "保存";
      save.onclick = () => {
        box.textContent = input.value;
        save.remove();
        edit.hidden = false;
      };
      edit.after(save);
    };
    const comment = document.querySelector(".workitemComment");
    const placeholder = comment.firstElementChild;
    placeholder.onclick = () => {
      const input = document.createElement("textarea");
      const submit = document.createElement("button");
      submit.id = "submit";
      submit.textContent = "提交";
      submit.onclick = () => {
        const row = document.createElement("li");
        const body = document.createElement("span");
        body.className = "commentContent";
        body.textContent = input.value;
        row.append("成员乙：", body);
        document.querySelector(".globalTimeLineWrap").prepend(row);
        comment.replaceChildren(placeholder);
      };
      comment.replaceChildren(input, submit);
    };
  });
  item = await snapshot();
  assert.equal(item.number, "TEST-123");
  assert.equal(item.blocked, undefined);
});

async function invoke(field, phase, before = "", address = url) {
  const args = JSON.stringify({ url:address, item, field, phase, before, text });
  return JSON.parse(await page.evaluate(`(${note}\n)(${args},(${inspect}\n))`));
}
async function prepare(field, expected) {
  const result = await invoke(field, "read");
  assert.deepEqual(result, { before: expected });
  assert.deepEqual(await events(), []);
  const run = phase => invoke(field, phase, result.before);
  for (const phase of ["open", "insert"]) assert.deepEqual(await run(phase), { ok: true }, phase);
  return run;
}
async function submitAndVerify(run) {
  for (const phase of ["submit", "verify", "verify"]) assert.deepEqual(await run(phase), { ok: true }, phase);
}

test("描述保留原文并换行追加一次，保存结果变化后核对失败", async () => {
  const run = await prepare("description", "原描述");
  assert.equal(await description.locator("textarea").inputValue(), "原描述\n" + text);
  await submitAndVerify(run);
  assert.equal(await description.innerText(), "原描述\n" + text);
  await description.evaluate(el => { el.textContent = "原描述"; });
  assert.deepEqual(await run("verify"), { ok: false });
  assert.deepEqual(await clicks(), ["edit", "save"]);
});

test("已保存的仓颉描述保留 editable 标记，能读取、在末尾粘贴并核对保存结果", async () => {
  await description.evaluate(box => {
    box.classList.add("workitemDetailEditorSaved");
    const doc = document.createElement("div");
    doc.dataset.cangjieEditable = "true";
    doc.dataset.cangjieKey = "description";
    function paragraph(value) {
      const block = document.createElement("div");
      block.dataset.type = "paragraph";
      block.dataset.cangjieLeafBlock = "";
      const leaf = document.createElement("span");
      leaf.dataset.cangjieLeaf = "";
      leaf.dataset.cangjieKey = "p" + doc.childElementCount + ":0";
      leaf.textContent = value;
      block.append(leaf);
      doc.append(block);
    }
    paragraph(box.innerText);
    box.replaceChildren(doc);
    const edit = document.querySelector("#edit");
    edit.onclick = () => {
      edit.hidden = true;
      box.classList.remove("workitemDetailEditorSaved");
      doc.insertAdjacentHTML("afterend", '<i data-cangjie-caret data-cangjie-point="p0-3"></i>');
      const input = document.createElement("textarea");
      input.dataset.cangjieDockey = "description";
      input.onpaste = event => {
        event.preventDefault();
        const [head, ...lines] = event.clipboardData.getData("text/plain").split("\n");
        doc.lastElementChild.firstElementChild.textContent += head;
        lines.forEach(paragraph);
      };
      document.body.append(input);
      const save = document.createElement("button");
      save.id = "save";
      save.textContent = "保存";
      save.onclick = () => {
        input.remove();
        box.querySelector("[data-cangjie-caret]").remove();
        box.classList.add("workitemDetailEditorSaved");
        save.remove();
        edit.hidden = false;
      };
      edit.after(save);
    };
  });
  const run = await prepare("description", "原描述");
  assert.deepEqual(await description.locator("[data-cangjie-leaf]").allTextContents(), ["原描述", text]);
  await submitAndVerify(run);
  assert.deepEqual(await invoke("description", "read"), { before: "原描述\n" + text });
  assert.deepEqual(await events(), [["click", "edit"], ["paste", ""], ["click", "save"]]);
  await page.locator("#edit").evaluate(el => { el.hidden = true; });
  assert.deepEqual(await invoke("description", "read"), { error: "draft" });
});

for (const [field, selector] of [["description", "section"], ["comment", ".workitemComment"], ["comment", ".globalTimeLineWrap"]]) {
  test(`拒绝关联工作项中的 ${selector}，即使主工作项快照未变`, async () => {
    const { before } = await invoke(field, "read");
    assert.equal(typeof before, "string");
    await page.locator(selector).evaluate(el => { el.dataset.workitemId = "other"; });
    assert.deepEqual(await snapshot(), item);
    assert.deepEqual(await invoke(field, "read"), { error: "changed" });
    assert.deepEqual(await invoke(field, "open", before), { error: "changed" });
    assert.deepEqual(await events(), []);
  });
}

for (const [field, selector] of [["description", ".workitemDetailEditor"], ["comment", ".workitemComment"]]) {
  test(`保留已有 ${field} 草稿`, async () => {
    const box = page.locator(selector);
    await box.evaluate(el => { el.innerHTML = "<textarea>未提交草稿</textarea>"; });
    assert.deepEqual(await invoke(field, "read"), { error: "draft" });
    assert.equal(await box.locator("textarea").inputValue(), "未提交草稿");
    assert.deepEqual(await events(), []);
  });
}

test("提交前动态已变化时保留评论草稿，不点击提交", async () => {
  const run = await prepare("comment", JSON.stringify(history));
  await timeline.evaluate(el => el.insertAdjacentHTML("beforeend", "<li>另一条动态</li>"));
  assert.deepEqual(await run("submit"), { error: "changed" });
  assert.equal(await page.locator(".workitemComment textarea").inputValue(), text);
  assert.deepEqual(await clicks(), ["comment"]);
});

test("评论只认可一条新增同文评论，不能用已有同文、普通动态或被改写的历史通过核对", async () => {
  const run = await prepare("comment", JSON.stringify(history));
  await submitAndVerify(run);
  assert.deepEqual(await timeline.locator("li").allInnerTexts(), ["成员乙：" + text, ...history]);
  const fresh = timeline.locator("li").first();
  await fresh.locator("span").evaluate(el => { el.textContent += "！"; });
  assert.deepEqual(await run("verify"), { ok: false });
  await fresh.locator("span").evaluate((el, value) => { el.textContent = value; el.className = ""; }, text);
  assert.deepEqual(await run("verify"), { ok: false });
  await fresh.locator("span").evaluate(el => { el.className = "commentContent"; });
  await timeline.evaluate(el => { el.lastElementChild.textContent = "历史变更"; });
  assert.deepEqual(await run("verify"), { ok: false });
  await timeline.evaluate(el => {
    el.lastElementChild.textContent = "状态变更";
    el.append(el.firstElementChild.cloneNode(true));
  });
  assert.deepEqual(await run("verify"), { wait: true });
  await timeline.evaluate(el => el.lastElementChild.remove());
  assert.deepEqual(await run("verify"), { ok: true });
  await fresh.evaluate(el => el.remove());
  assert.deepEqual(await run("verify"), { wait: true });
  assert.deepEqual(await clicks(), ["comment", "submit"]);
});

test("保存后编辑按钮仅悬停时显示，评论正文位于有标识的富文本记录", async () => {
  await page.evaluate(value => {
    const editor = document.querySelector('.workitemDetailEditor');
    editor.classList.add('workitemDetailEditorSaved');
    editor.innerHTML='<div data-cangjie-editable="true"></div>';
    editor.firstChild.textContent=value;
    document.querySelector('#edit').style.opacity='0';
    const entry=document.createElement('li');
    entry.innerHTML='<div class="commentItemHeader--commentItemHeader--demo"></div><div class="commentItemContent--commentItemContent--demo"><div class="commentEditor-234"><div class="aone-editor"></div></div></div>';
    entry.querySelector('.aone-editor').textContent=value;
    document.querySelector('.globalTimeLineWrap').prepend(entry);
  }, text);
  assert.deepEqual(await invoke('description','verify'),{ok:true});
  assert.deepEqual(await invoke('comment','verify',JSON.stringify(history)),{ok:true});
  await timeline.locator('.commentEditor-234').evaluate(el=>el.className='unverified');
  assert.deepEqual(await invoke('comment','verify',JSON.stringify(history)),{ok:false});
  assert.deepEqual(await events(),[]);
});


test("产品类需求的描述与评论沿用原工作项校验和单次提交", async () => {
  const requirement = url.replace("/bug/", "/req/");
  await page.evaluate(address => window.history.replaceState(null, "", address), requirement);
  assert.deepEqual(await invoke("description","read","",requirement), {error:"changed"});
  await page.getByText("缺陷", {exact:true}).evaluate(el => el.innerText = "产品类需求");
  for (const field of ["description", "comment"]) {
    const { before } = await invoke(field, "read", "", requirement);
    assert.equal(before, field === "description" ? "原描述" : JSON.stringify(history));
    const change = phase => invoke(field, phase, before, requirement);
    for (const phase of ["open", "insert"]) assert.deepEqual(await change(phase), {ok:true});
    await submitAndVerify(change);
  }
  assert.equal(await description.innerText(), "原描述\n"+text);
  assert.deepEqual(await timeline.locator("li").allInnerTexts(), ["成员乙：" + text, ...history]);
  assert.deepEqual(await clicks(), ["edit", "save", "comment", "submit"]);
});

test("需求的空目标行在核对光标后补充一次，保留后续 wiki 段落", async () => {
  const requirement = url.replace("/bug/", "/req/");
  const before = "目标：\n需求wiki：";
  await page.evaluate(address => window.history.replaceState(null, "", address), requirement);
  await page.getByText("缺陷", {exact:true}).evaluate(el => el.innerText = "产品类需求");
  await description.evaluate(box => {
    const doc = document.createElement("div");
    doc.dataset.cangjieEditable = "true";
    doc.dataset.cangjieKey = "desc";
    for (const [i, val] of ["目标：", "需求wiki：", "\ufeff"].entries()) {
      const block = document.createElement("div");
      block.dataset.type = "paragraph";
      block.dataset.cangjieLeafBlock = "";
      const span = document.createElement("span");
      span.dataset.cangjieLeaf = "true";
      span.dataset.cangjieKey = "p" + i + ":0";
      span.textContent = val;
      block.append(span);
      doc.append(block);
    }
    box.replaceChildren(doc);
    box.insertAdjacentHTML("beforeend", '<i data-cangjie-caret data-cangjie-point="p2-0"></i>');
    const input = document.createElement("textarea");
    input.dataset.cangjieDockey = "desc";
    document.body.append(input);
    input.focus();
    input.onpaste = event => {
      event.preventDefault();
      doc.firstElementChild.firstElementChild.textContent += event.clipboardData.getData("text/plain");
    };
  });
  const insert = async () => JSON.parse(await page.evaluate(`(${note}\n)(${JSON.stringify({
    url:requirement, item, field:"description", phase:"insert", before, text:"目标：完成验收"
  })},(${inspect}\n))`));
  assert.deepEqual(await insert(),{wait:true});
  assert.equal((await events()).filter(e=>e[0]==="paste").length,0);
  await description.locator("[data-cangjie-caret]").evaluate(el=>el.dataset.cangjiePoint="p0-3");
  assert.deepEqual(await insert(),{ok:true});
  assert.deepEqual(await description.locator("[data-cangjie-leaf]").allTextContents(), ["目标：完成验收","需求wiki：","\uFEFF"]);
  assert.deepEqual(await insert(),{error:"draft"});
  assert.equal((await events()).filter(e=>e[0]==="paste").length,1);
  await description.evaluate(box => {
    const doc = box.querySelector("[data-cangjie-editable]");
    doc.firstElementChild.firstElementChild.textContent = "目标：";
    while (doc.children.length > 1) doc.lastElementChild.remove();
  });
  const insertSingle = async prior => JSON.parse(await page.evaluate(`(${note}\n)(${JSON.stringify({
    url:requirement, item, field:"description", phase:"insert", before:prior, text:"目标：完成验收"
  })},(${inspect}\n))`));
  assert.deepEqual(await insertSingle("目标："), {ok:true});
  assert.deepEqual(await description.locator("[data-cangjie-leaf]").allTextContents(), ["目标：完成验收"]);
  await description.locator("[data-cangjie-caret]").evaluate(el=>el.dataset.cangjiePoint="p0-7");
  assert.deepEqual(await insertSingle("目标：完成验收"), {ok:true});
  assert.deepEqual(await description.locator("[data-cangjie-leaf]").allTextContents(), ["目标：完成验收\n目标：完成验收"]);
});
