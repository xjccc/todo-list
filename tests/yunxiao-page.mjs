// Intercept every request before navigating. No real account, network or data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const code = readFileSync(new URL("../src-tauri/src/integrations/yunxiao_page.js", import.meta.url), "utf8").trim();
const url = "https://devops.aliyun.com/projex/project/demo/bug/task";
const today = "2026-12-29", tomorrow = "2026-12-30";
const native = `<select><option value="opened">再次打开</option>
  <option value="doing">处理中</option><option value="done">已完成</option></select>`;
const markup = (status = native, date = '<input type="date">') => `
  <header><span aria-label="当前账号：成员甲">头像</span></header>
  <main data-workitem-id="task">
    <h1>TEST-123 验收示例</h1>
    <h2>基础字段</h2>
    <div><span>工作项类型</span><div>缺陷</div></div>
    <div><span>状态</span><div id="state">${status}</div></div>
    <div><div><span>负责人</span><i>*</i></div><div>成员乙</div></div>
    <div><div><span>计划开始时间</span></div><div id="start">${date}</div></div>
    <div><span>计划完成时间</span><div id="finish">${date}</div></div>
    <h2>工时</h2>
    <div><span>预计工时</span><div>2h</div></div>
    <div><span>实际工时</span><div id="actual"><span id="total">0h</span> <button id="log">＋ 登记</button></div></div>
  </main>
  <aside><button>登记</button><button>已完成</button><button>确定</button></aside>`;
const custom = markup('<button aria-haspopup="listbox" aria-controls="options">再次打开</button>',
  '<button aria-controls="calendar">请选择日期</button>');
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
try {
  const context = await browser.newContext({serviceWorkers: "block"});
  await context.route("**/*", route => route.request().url() === url
    ? route.fulfill({contentType: "text/html", body: "<!doctype html><html lang=zh-CN></html>"})
    : route.abort());
  const page = await context.newPage();
  await page.goto(url);
  const render = async (body = markup()) => {
    await page.setContent("<!doctype html>" + body);
    await page.evaluate(() => {
      window.events = [];
      window.submissions = [];
      for (const type of ["click","change","input","submit","focusin"]) {
        document.addEventListener(type, event => window.events.push([type, event.target.id]), true);
      }
      document.getElementById("log").onclick = () => {
        document.body.insertAdjacentHTML("beforeend", `<div role="dialog">
          <h3>登记工时</h3>
          <label for="when">工作日期</label><input type=date id="when" value="2026-12-30">
          <div><label for="amount">实际工时</label><div><input id="amount" type=number step=0.01> 小时</div></div>
          <button id="save">确定</button></div>`);
        document.querySelector("#save").onclick = e => {
          const amount = Number(document.querySelector("#amount").value);
          window.submissions.push(amount);
          document.querySelector("#total").textContent = amount + "h";
          e.target.closest("[role=dialog]").remove();
        };
      };
    });
  };
  const invoke = async (arg={}) => JSON.parse(await page.evaluate(`(${code})(${JSON.stringify({url,op:"read",...arg})})`));
  const events = () => page.evaluate(() => window.events);
  async function untouched(arg, error) {
    const before = await events();
    assert.deepEqual(await invoke(arg), {error});
    assert.deepEqual(await events(), before);
  }
  const status = (expected, name, phase) => ({op:"status", expected, status:name, phase});
  const date = (expected, field="plannedStart", phase) => ({op:"date",expected,field,date:field==="plannedStart"?today:tomorrow,phase});
  const effort = (expected, phase) => ({op:"effort",expected,phase,date:tomorrow,minutes:90});
  const sent = {sent:true};
  await render();
  const snapshot = await invoke();
  assert.deepEqual(snapshot, {title:"验收示例",number:"TEST-123",status:"再次打开",account:"成员甲",
    plannedStart:null,plannedFinish:null,effortMinutes:0,stamp:await page.evaluate(()=>String(performance.timeOrigin))});
  assert.deepEqual(await events(), []);
  await untouched({url:url+"?stale"}, "CHANGED");
  await untouched({op:"status",status:"处理中"}, "CHANGED");
  for (const key of Object.keys(snapshot)) {
    await untouched(date({...snapshot,[key]:"changed"}),"CHANGED");
  }
  await untouched({...date(snapshot),date:"2026-02-30"}, "INVALID");
  await untouched(status(snapshot,"已完成"), "INVALID");
  await untouched(effort(snapshot), "EFFORT_UNSUPPORTED");

  assert.deepEqual(await invoke(date(snapshot)),sent);
  await untouched(date(snapshot), "CHANGED");
  const dated = {...snapshot,plannedStart:today};
  assert.deepEqual(await invoke(),dated);
  assert.deepEqual(await invoke(status(dated,"处理中")),sent);
  const active={...dated,status:"处理中"};
  assert.deepEqual(await invoke(),active);
  assert.deepEqual(await invoke(date(active,"plannedFinish")),sent);
  const finishDated={...active,plannedFinish:tomorrow};
  assert.deepEqual(await invoke(status(finishDated,"已完成")),sent);
  const complete={...finishDated,status:"已完成"};
  assert.deepEqual(await invoke(),complete);
  assert.deepEqual(await invoke(effort(complete)),{next:"effortForm"});
  const changeWhen = day => page.locator("#when").evaluate((el, value) => { el.value = value; }, day);
  await changeWhen(today);
  await untouched(effort(complete,"effortForm"),"EFFORT_UNSUPPORTED");
  await changeWhen(tomorrow);
  const dialog = page.locator('[role="dialog"]');
  await dialog.evaluate(el=>el.insertAdjacentHTML("beforeend",'<div id="member"><span>登记人</span><span>成员乙</span></div>'));
  await untouched(effort(complete,"effortForm"),"EFFORT_UNSUPPORTED");
  await page.locator("#member").evaluate(el=>el.remove());
  assert.deepEqual(await invoke(effort(complete,"effortForm")),{next:"effortSubmit"});
  await untouched(effort(complete,"effortForm"),"BLOCKED");
  await dialog.evaluate(el=>el.insertAdjacentHTML("beforeend",'<button id="duplicate">确定</button>'));
  await untouched(effort(complete,"effortSubmit"),"AMBIGUOUS");
  await page.locator("#duplicate").evaluate(el=>el.remove());
  const amount = value => page.locator("#amount").evaluate((el, value) => { el.value = value; }, value);
  await amount("2");
  await untouched(effort(complete,"effortSubmit"),"CHANGED");
  await amount("1.5");
  await dialog.evaluate(el=>el.insertAdjacentHTML("beforeend",'<div id="overlay" style="position:fixed;inset:0"></div>'));
  await untouched(effort(complete,"effortSubmit"),"BLOCKED");
  await page.locator("#overlay").evaluate(el=>el.remove());
  assert.deepEqual(await invoke(effort(complete,"effortSubmit")),sent);
  assert.deepEqual(await invoke(),{...complete,effortMinutes:90});
  await untouched(effort(complete),"CHANGED");
  assert.deepEqual(await page.evaluate(()=>window.submissions),[1.5]);
  assert.deepEqual((await events()).filter(([type])=>type==="click"),[["click","log"],["click","save"]]);

  await render(custom);
  await page.evaluate(() => {
    const dates = document.querySelector("#start button"), state = document.querySelector("#state button");
    dates.onclick = () => {
      document.body.insertAdjacentHTML("beforeend",`<div role=grid id=calendar><button title="2026-11-29">29</button>
        <button id=targetDate title="2026-12-29">29</button></div>`);
      document.querySelector("#targetDate").onclick = () => {
        dates.textContent="2026/12/29";
        document.querySelector("#calendar").remove();
      };
    };
    state.onclick = () => {
      document.body.insertAdjacentHTML("beforeend",`<div role=listbox id=options>
        <div role=option id=targetStatus>处理中</div><div role=option>已完成</div></div>`);
      document.querySelector("#targetStatus").onclick = () => {
        state.textContent="处理中";
        document.querySelector("#options").remove();
      };
    };
  });
  assert.deepEqual(await invoke(),snapshot);
  assert.deepEqual(await invoke(date(snapshot)),{next:"dateOption"});
  assert.deepEqual(await invoke(date(snapshot,"plannedStart","dateOption")),sent);
  assert.deepEqual(await invoke(),dated);
  assert.deepEqual(await invoke(status(dated,"处理中")),{next:"statusOption"});
  await page.locator("#options").evaluate(el=>el.insertAdjacentHTML("beforeend",'<div role=option id=duplicate>处理中</div>'));
  await untouched(status(dated,"处理中","statusOption"),"AMBIGUOUS");
  await page.locator("#duplicate").evaluate(el=>el.remove());
  assert.deepEqual(await invoke(status(dated,"处理中","statusOption")),sent);
  assert.deepEqual(await invoke(),active);

  // A profile in global navigation is separate from the assignee in the
  // issue header. A permanent navigation menu is not a status picker.
  const dashboard = markup('<div style="cursor:pointer">再次打开<i></i></div>',
      '<div style="cursor:pointer"><span>请选择日期</span><i></i></div>')
    .replace(/<header>.*<\/header>/, `<nav class="global-header"><div role="menu">工作项</div>
      <div class="userAvatar"><img alt="成员甲"></div></nav>`)
    .replace("<h1>TEST-123 验收示例</h1>", `<header><img class="avatar" alt="成员乙"><div class="workitem-title">
      <textarea placeholder="工作项标题">TEST-123 验收示例</textarea><button>更多</button></div></header>`)
    .replace("工作项类型</span>",'工作项类型</span><i role="img"></i>')
    .replace("计划完成时间</span>",'计划完成时间</span><i>*</i>')
    .replace('id="total">0h','id="total" title="实际工时：0h">');
  await render(dashboard);
  assert.deepEqual(await invoke(),snapshot);
  await page.locator("#start > div").evaluate(el => {
    el.onclick = () => {
      document.body.insertAdjacentHTML("beforeend",`<div class="ant-picker-dropdown">
        <div class="ant-picker-header-view">2026年 12月</div>
        <table><tr><td class="prev-month">29</td><td><button title="2026-11-29">29</button></td>
        <td><button id="correct">29</button></td></tr></table></div>`);
      document.querySelector("#correct").onclick = () => {
        el.textContent="2026年12月29日";
        document.querySelector(".ant-picker-dropdown").remove();
      };
    };
  });
  assert.deepEqual(await invoke(date(snapshot)),{next:"dateOption"});
  assert.deepEqual(await invoke(date(snapshot,"plannedStart","dateOption")),sent);
  assert.deepEqual(await invoke(),dated);
  assert.deepEqual(await invoke(status(dated,"处理中")),{next:"statusOption"});
  await page.locator("aside").evaluate(el=>el.insertAdjacentHTML("beforeend",
    '<div role="listbox"><div role="option" id="otherIssue">处理中</div></div>'));
  const beforeWait = await events();
  assert.deepEqual(await invoke(status(dated,"处理中","statusOption")),{wait:true});
  assert.deepEqual(await events(),beforeWait);
  await page.evaluate(() => {
    document.body.insertAdjacentHTML("beforeend",`<div class="ant-select-dropdown">
      <div class="ant-select-item-option" id="doing">处理中</div></div>`);
    document.querySelector("#doing").onclick = () => {
      document.querySelector("#state > div").textContent="处理中";
      document.querySelector(".ant-select-dropdown").remove();
    };
  });
  assert.deepEqual(await invoke(status(dated,"处理中","statusOption")),sent);
  assert.deepEqual(await invoke(),active);
  assert.equal((await events()).some(([,id])=>id==="otherIssue"),false);
  await render(dashboard.replace('alt="成员甲"','alt="用户头像"'));
  assert.equal((await invoke()).accountUnavailable,true);
  await render(dashboard.replace('alt="成员甲"','alt="用户头像"').replace('class="avatar"','class="user-avatar"'));
  assert.equal((await invoke()).accountUnavailable,true);
  await render(dashboard.replace('data-workitem-id="task"','data-project-id="other"'));
  await untouched({}, "CHANGED");
  // Reading a long history should not run a layout check on every activity
  // node. Count visibility checks instead of using a machine-dependent timer.
  const entry = '<div class="comment"><span>状态</span><span>已完成</span><p title="实际工时：2h">实际工时 2h</p></div>';
  await render(markup().replace("</main>", `<section role="log">${entry.repeat(500)}</section>
    <div style="display:none" aria-label="实际工时：1h">实际工时 1h</div></main>`));
  await page.evaluate(() => {
    window.activityChecks = 0;
    for (const node of document.querySelectorAll("[role=log] *")) {
      node.checkVisibility = function(options) {
        window.activityChecks++;
        return Element.prototype.checkVisibility.call(this, options);
      };
    }
  });
  assert.deepEqual(await invoke(), snapshot);
  assert.equal(await page.evaluate(() => window.activityChecks), 0);
  assert.deepEqual(await events(), []);
  await page.locator("main").evaluate(el => el.insertAdjacentHTML("beforeend", '<span title="实际工时：1h">工时汇总</span>'));
  assert.equal((await invoke()).effortMinutes, null, "工时合计冲突时不得选取其中一项");
  await untouched(date(snapshot), "CHANGED");

  await render(markup() + '<input type="password">');
  await untouched({}, "LOGIN_REQUIRED");
  await render(markup() + '<div hidden><span>状态</span><span>待确认</span></div>');
  assert.deepEqual(await invoke(),snapshot);
  // A page can show the project list, a detail and its related items together.
  // Bind to the item in the URL before deciding whether a field is duplicated.
  const related = `<article data-workitem-id="other"><div><span>工作项类型</span><span>缺陷</span></div>
    <span class="workitem-title">其他缺陷</span><span class="workitem-number">OTHER-7</span>
    <div><span>状态</span><select id="other-state"><option>新建</option></select></div>
    <div><span>计划开始时间</span><input type=date id="other-start"></div>
    <span title="实际工时：3h">实际工时 3h</span></article>`;
  const inside = html => markup().replace("</main>", html + "</main>");
  await render(related + inside(related.replaceAll("other", "nested")));
  assert.deepEqual(await invoke(), snapshot);
  assert.deepEqual(await invoke(), snapshot);
  assert.deepEqual(await events(), []);
  assert.deepEqual(await invoke(date(snapshot)),sent);
  assert.deepEqual(await invoke(status(dated,"处理中")),sent);
  assert.deepEqual(await invoke(), active);
  assert.equal(await page.locator("#nested-start").inputValue(),"");
  assert.equal(await page.locator("#nested-state").inputValue(),"新建");
  await render(inside('<section data-workitem-id="other"><input aria-label="计划完成时间" type=date></section>')
    .replace('计划完成时间</span>', '其他日期</span>'));
  assert.equal((await invoke()).blocked, "DATES");
  await untouched(date(snapshot), "CHANGED");

  // A matching wrapper is not proof that its descendants belong to the item.
  for (const wrong of ['data-workitem-id="other"', 'data-work-item-id="other"', 'data-project-id="other"']) {
    for (const body of [
      markup().replace('<input type="date">',`<input type="date" ${wrong}>`),
      markup(`<button ${wrong}>再次打开</button>`),
      markup().replace('TEST-123 验收示例', `<b ${wrong}>TEST-123 验收示例</b>`),
    ]) {
      await render(body + related);
      await untouched({}, "CHANGED");
      await untouched(date(snapshot), "CHANGED");
      await untouched(status(snapshot,"处理中"), "CHANGED");
    }
  }
  await render(markup().replace('data-workitem-id="task"', 'data-workitem-id="task" data-work-item-id="other"'));
  await untouched({}, "CHANGED");
  await render(markup().replace('<span>工作项类型', '<span data-workitem-id="other">工作项类型'));
  await untouched({}, "NOT_FOUND");
  for (const linked of [true,false]) {
    await render(linked ? custom : custom.replace('aria-controls="options"',''));
    assert.deepEqual(await invoke(status(snapshot,"处理中")),{next:"statusOption"});
    await page.evaluate(() => document.body.insertAdjacentHTML("beforeend",
      '<div data-workitem-id="other"><div role="listbox" id="options"><div role="option">处理中</div></div></div>'));
    await untouched(status(snapshot,"处理中","statusOption"),"CHANGED");
  }

  const quoted = '<span class="workitem-title">历史标题</span><span class="workitem-number">OLD-1</span>';
  await render(inside(`<div class="description">${quoted}</div><div role="log">${quoted}</div>`));
  assert.deepEqual(await invoke(),snapshot);
  const heading = '<span class="workitem-number">TEST-123</span><span class="workitem-title">验收示例</span>';
  await render(inside(heading + heading));
  assert.deepEqual(await invoke(),snapshot);
  await render(inside(heading + '<span class="workitem-title">TEST-123 验收示例</span>')
    .replace("data-workitem-id=", "data-work-item-id="));
  assert.deepEqual(await invoke(),snapshot);
  await render(inside('<div data-workitem-id="other"><span aria-label="当前账号：成员乙"></span></div>')
    .replace("当前账号：成员甲","头像"));
  assert.equal((await invoke()).accountUnavailable, true);
  await untouched(date(snapshot),"CHANGED");
  assert.deepEqual(await events(),[]);

  async function conflict(body, field, count = 2) {
    await render(body);
    const result = await invoke();
    assert.deepEqual(result, {error:"AMBIGUOUS",field,count});
    await untouched(date(snapshot), "AMBIGUOUS");
    assert.deepEqual(await events(),[]);
  }
  const nestedTitle = markup().replace("TEST-123 验收示例", 'TEST-123 <span class="workitem-title">验收示例</span>');
  await render(nestedTitle);
  assert.deepEqual(await invoke(), snapshot);
  const editableHeading = nestedTitle.replace('class="workitem-title"', 'class="workitem-title" contenteditable="true"');
  // Each of the seven boundaries can split independently without changing the rendered serial.
  const headingLocator = page.locator("h1");
  assert.equal(snapshot.number.length, 8);
  for (let mask = 0; mask < 128; mask++) {
    await render(editableHeading);
    const parts = await headingLocator.evaluate((el, bits) => {
      const before = el.innerText;
      for (let i = 7; i > 0; i--) {
        if (bits & (1 << (i - 1))) el.firstChild.splitText(i);
      }
      return { unchanged: before === el.innerText, count: el.childNodes.length };
    }, mask);
    assert.ok(parts.unchanged);
    const original = await invoke();
    assert.deepEqual(original, snapshot, `split mask ${mask}`);
    await headingLocator.evaluate(el => el.firstChild.replaceData(0, 1, "X"));
    assert.equal((await invoke()).number, "XEST-123");
    await untouched(date(original), "CHANGED");
    await untouched(status(original, "处理中"), "CHANGED");
    assert.deepEqual(await events(), []);
    assert.equal(await headingLocator.evaluate(el => el.childNodes.length), parts.count);
  }
  const explicitNumber = '<span class="workitem-number">TE<b>ST-123</b></span>';
  for (const display of [
    explicitNumber,
    'TE<span>ST</span>-<b>123</b>',
    'TE<i hidden>OTHER-9</i>ST-123 <button>OTHER-8</button>',
    'TE<span aria-hidden="true">OTHER-9</span>ST-123',
  ]) {
    await render(editableHeading.replace("TEST-123", display));
    assert.deepEqual(await invoke(), snapshot);
  }
  await conflict(editableHeading.replace("TEST-123", explicitNumber + "OTHER-9"), "NUMBER");
  for (const display of ["TEST-123<br>OTHER-9", "TEST-123<button></button>OTHER-9",
    '<span style="display:block">TEST-123</span>OTHER-9']) {
    await conflict(editableHeading.replace("TEST-123", display), "NUMBER");
  }
  await render(editableHeading);
  const beforeRenumber = await invoke();
  assert.deepEqual(beforeRenumber, snapshot);
  await page.locator("h1").evaluate(el => { el.firstChild.textContent = "OTHER-9 "; });
  await untouched(date(beforeRenumber), "CHANGED");
  await untouched(status(beforeRenumber, "处理中"), "CHANGED");
  assert.deepEqual(await events(), []);
  assert.equal(await page.locator("#start input").inputValue(), "");
  await conflict(editableHeading.replace("</main>", '<span class="workitem-number">OTHER-9</span></main>'), "NUMBER");
  await conflict(editableHeading.replace("TEST-123 ", "<b>OTHER-9</b> TEST-123 "), "NUMBER");
  for (const title of ["HTTP-404 页面打不开", "#123 回归", "TEST-123 这是标题"]) {
    await render(editableHeading.replace("验收示例", title));
    assert.deepEqual(await invoke(), {...snapshot, title});
  }
  await render(editableHeading.replace("验收示例", '<span class="workitem-number">HTTP-404</span> 页面打不开'));
  assert.deepEqual(await invoke(), {...snapshot, title:"HTTP-404 页面打不开"});
  const decoratedHeading = editableHeading
    .replace("TEST-123 ", '<i hidden>OTHER-1</i><b>TEST-123</b><i style="display:none">OTHER-2</i>')
    .replace("</h1>", "<span>OTHER-3</span></h1>")
    .replace("</main>", '<div class="workitemDetailWrapper"><h1>OTHER-4 关联项</h1></div></main>');
  await render(decoratedHeading);
  assert.deepEqual(await invoke(), snapshot);
  await render(editableHeading.replace("TEST-123 ", '<span aria-hidden="true">TEST-123</span>'));
  assert.deepEqual(await invoke(), {...snapshot, number:""});
  await render(editableHeading.replace("TEST-123 ", "<b>#123</b> ").replace("验收示例", "HTTP-404 页面打不开"));
  assert.deepEqual(await invoke(), {...snapshot, number:"#123", title:"HTTP-404 页面打不开"});
  // The full-page toolbar renders the serial in two spans styled like titles.
  const badge = `<div class="workItemTitle--root"><span class="workitemIcon"></span><span class="workItemTitle--caption">`
    + '<span class="workItemTitle--prefix">TE</span><span class="workItemTitle--suffix">ST-123</span>'
    + '<button hidden>复制编号</button></span></div>';
  const fullPage = markup().replace('<main data-workitem-id="task">', '<div class="workitemDetailWrapper">')
    .replace('<h1>TEST-123 验收示例</h1>', `<div class="pageToolbar">${badge}</div>
      <div class="workitemDetailContent"><span class="workItemTitle--input">
        <textarea placeholder="请输入标题">验收示例</textarea></span></div>`)
    .replace('</main>', '</div>');
  // A complete row can have a valid label and control but belong to another detail.
  for (const placement of ["sibling", "nested"]) {
    await render(fullPage);
    await page.evaluate(where => {
      const root = document.querySelector(".workitemDetailWrapper");
      const other = document.createElement("div");
      other.className = "workitemDetailWrapper";
      if (where === "nested") root.append(other);
      else root.after(other);
      other.append(document.querySelector("#start").parentElement);
    }, placement);
    await untouched(date(snapshot), "CHANGED");
    assert.equal(await page.locator("#start input").inputValue(), "", placement);
    assert.equal((await invoke()).blocked, "DATES", placement);
  }
  for (const title of ["HTTP-404 页面打不开", "#123 回归", "TEST-123 这是标题"]) {
    await render(fullPage);
    await page.locator("textarea").evaluate((el, text) => { el.value = text; }, title);
    assert.deepEqual(await invoke(), {...snapshot, title});
    await untouched(date(snapshot), "CHANGED");
  }
  await render(fullPage);
  assert.deepEqual(await invoke(), snapshot);
  await page.locator("textarea").evaluate(el => { el.value = "已更新"; });
  assert.deepEqual(await invoke(), {...snapshot, title:"已更新"});
  await untouched(date(snapshot), "CHANGED");
  await render(fullPage.replace("ST-123", "ST-456"));
  await untouched(date(snapshot), "CHANGED");
  await render(fullPage.replace('<span aria-label="当前账号：成员甲">头像</span>', '<div class="nav-avatar"><img></div>'));
  const unnamed = {...snapshot, account:"", accountUnavailable:true};
  assert.deepEqual(await invoke(), unnamed);
  await untouched(effort(unnamed), "CHANGED");
  await untouched(date(snapshot), "CHANGED");
  await render(fullPage);
  await untouched(date(unnamed), "CHANGED");
  await render(fullPage.replace("</header>", '<span aria-label="当前账号：成员乙">头像</span></header>'));
  assert.equal((await invoke()).blocked, "ACCOUNT");
  await untouched(date(unnamed), "CHANGED");
  await render(fullPage.replace("当前账号：成员甲", "头像").replace("计划完成时间", "其他字段"));
  assert.equal((await invoke()).blocked, "DATES");
  await render(fullPage.replace("当前账号：成员甲", "头像").replace('id="state"', 'id="state" aria-disabled="true"'));
  assert.equal((await invoke()).blocked, "READ_ONLY");
  await render(fullPage.replace("当前账号：成员甲", "当前账号：未登录"));
  await untouched({}, "LOGIN_REQUIRED");
  await render(fullPage.replace("当前账号：成员甲", "头像").replace("</header>", "<button>登录</button></header>"));
  await untouched({}, "LOGIN_REQUIRED");
  await render(fullPage.replace("当前账号：成员甲", "头像").replace("</header>", '<form action="/login"><input type="password"></form></header>'));
  await untouched({}, "LOGIN_REQUIRED");
  await render(fullPage.replace("当前账号：成员甲", "头像"));
  await untouched(date(unnamed), "CHANGED");
  await untouched(status(unnamed, "处理中"), "CHANGED");
  await render(fullPage.replace("当前账号：成员甲", "头像"));
  await untouched(date(snapshot), "CHANGED");
  for (const incomplete of [
    fullPage.replace(/<textarea.*?<\/textarea>/, ""),
    fullPage.replace('class="workitemDetailContent"', 'class="workitemDetailWrapper workitemDetailContent"'),
    fullPage.replace('placeholder="请输入标题"', ""),
  ]) {
    await render(incomplete);
    await untouched({}, "NOT_FOUND");
    await untouched(date(snapshot), "NOT_FOUND");
  }
  await render(fullPage.replace(badge, badge + badge));
  assert.deepEqual(await invoke(), snapshot);
  await conflict(fullPage.replace(badge, badge + badge.replace("ST-123", "ST-456")), "NUMBER");
  await conflict(fullPage.replace(badge, badge + '<span class="workitem-title">另一个标题</span>'), "TITLE");
  await conflict(fullPage.replace('class="pageToolbar"', 'class="unrelated"'), "TITLE");
  await conflict(fullPage.replace(badge, '<span class="workitem-title">TEST-123</span>'), "TITLE");
  await conflict(fullPage.replace(badge, badge.replace('<div class=', '<div aria-label="缺陷标题" class=')), "TITLE");
  await conflict(fullPage.replace(badge, badge.replace("ST-123", "ST-123 附加文字")), "TITLE");
  await render(fullPage.replace(badge, badge.replace('<span class="workItemTitle--suffix"', '<span data-workitem-id="other" class="workItemTitle--suffix"')));
  await untouched({}, "CHANGED");
  await untouched(date(snapshot), "CHANGED");
  // A repeated heading must agree with the title, not with its toolbar.
  const toolbar = '<div class="workitem-title-actions"><button>复制链接</button><button>更多</button></div>';
  const richTitle = `<header class="workitem-title-wrapper">${heading}${toolbar}</header>`;
  const relatedLink = '<a href="/projex/project/demo/bug/another"><span class="workitem-number">OTHER-9</span>'
    + '<span class="workitem-title">关联缺陷</span></a>';
  for (const body of [
    inside(richTitle),
    inside(toolbar),
    inside('<div class="workitem-title">验收示例<button>更多</button></div>'),
    inside('<span class="workitem-title-icon"></span>'),
    inside('<span class="workitem-title" hidden>旧标题</span>'),
    inside(relatedLink),
    inside(heading + relatedLink),
    inside('<span aria-label="缺陷标题">验收示例</span>' + toolbar),
    markup().replace("<h1>TEST-123 验收示例</h1>", richTitle),
  ]) {
    await render(body);
    assert.deepEqual(await invoke(), snapshot);
    assert.deepEqual(await invoke(), snapshot);
    assert.deepEqual(await events(), []);
  }
  await conflict(inside(richTitle.replace("验收示例", "另一标题")), "TITLE");
  await conflict(inside(richTitle.replace("TEST-123", "OTHER-9")), "NUMBER");
  await conflict(inside(richTitle.replace(toolbar, "<span>另一段正文</span>")), "TITLE");
  await conflict(inside('<span aria-label="缺陷标题">不同标题</span>' + toolbar), "TITLE");
  await conflict(inside('<span class="workitem-title">不同标题</span>' + toolbar), "TITLE");
  for (const content of [
    '<button>不同标题</button>',
    '验收示例<button aria-label="缺陷标题">不同标题</button>',
    '验收示例<button>不同标题</button>',
    '<input hidden value="验收示例"><button>不同标题</button>',
    '<span style="display:none">验收示例</span><button>不同标题</button>',
  ]) {
    await conflict(inside(`<div class="workitem-title">${content}</div>`), "TITLE");
  }
  await render(inside(`<div class="workitem-title">${relatedLink}</div>`));
  await untouched({}, "CHANGED");
  await untouched(date(snapshot), "CHANGED");
  await conflict(inside('<a href="' + url + '" class="workitem-title">不同标题</a>'), "TITLE");
  await conflict(inside('<a href="/unknown" class="workitem-title">不同标题</a>'), "TITLE");
  await conflict(inside('<div class="workitem-title"><input value="验收示例"><input value="验收示例"></div>' + toolbar), "TITLE_INPUT");
  await render(inside(richTitle.replace("<button>", '<button data-workitem-id="other">')));
  await untouched({}, "CHANGED");
  await untouched(date(snapshot), "CHANGED");
  await conflict(nestedTitle.replace("</main>", '<span class="workitem-number">OTHER-9</span></main>'), "NUMBER");
  await conflict(markup() + markup(), "DETAIL");
  await conflict(inside('<div><span>事项类型</span><span>需求</span></div>'), "TYPE");
  await conflict(inside('<div><span>状态</span><span>待确认</span></div>'), "STATUS");
  await conflict(inside('<div><span>状态</span>' + native + '</div>'), "STATUS");
  await conflict(markup(native + native), "STATUS_CONTROL");
  await conflict(inside('<h1>其他缺陷</h1>'), "TITLE");
  await conflict(inside('<div class="workitem-title">TEST-123 不同标题</div>'), "TITLE");
  await conflict(inside('<div class="workitem-title"><input value="验收示例"><input value="验收示例"></div>'), "TITLE_INPUT");
  await conflict(inside('<span class="workitem-number">OTHER-9</span>'.repeat(2)), "NUMBER");
  await conflict(inside('<div class="workitem-title">OTHER-9 另一项</div>'), "NUMBER");
  await conflict(inside(heading + '<span class="workitem-number">OTHER-1</span>'), "NUMBER");
  await conflict(inside('<input aria-label="计划开始" type=date>'), "START");
  await conflict(inside('<input aria-label="计划完成" type=date>'), "FINISH");
  await conflict(inside('<span>实际工时</span><span>0h</span>'), "EFFORT");
  await conflict(inside(Array.from({length:103}, (_,i) => `<h1>其他标题${i}</h1>`).join('')), "TITLE",99);
  await render(markup().replace('id="task"','id="other"'));
  await untouched({}, "CHANGED");
  await render(markup().replace("当前账号：成员甲","当前账号：成员乙"));
  await untouched(date(snapshot), "CHANGED");
  await render(markup().replace("当前账号：成员甲","头像"));
  assert.equal((await invoke()).accountUnavailable,true);
  await untouched(date(snapshot), "CHANGED");
  await render(markup().replace("计划完成时间","其他时间"));
  assert.equal((await invoke()).blocked,"DATES");
  await render(markup().replace("0h",""));
  assert.equal((await invoke()).effortMinutes,null);
  await render(markup() + '<div style="position:fixed;inset:0;z-index:9;background:white"></div>');
  await untouched(date(snapshot), "BLOCKED");
  await render(markup() + '<div role=dialog>尚未保存</div>');
  await untouched(date(snapshot), "BLOCKED");
  await render(markup(native.replace('value="doing"','disabled value="doing"')));
  await untouched(status(snapshot,"处理中"), "BLOCKED");
  await untouched({...date(snapshot), requiredStatus:"处理中"}, "BLOCKED");
  await render(markup(native.replace('<option value="done">已完成</option>',"")));
  assert.deepEqual(await invoke({...date(snapshot), requiredStatus:"处理中"}), sent);
  assert.deepEqual(await invoke(status(dated,"处理中")), sent);
  await untouched({...date(active,"plannedFinish"), requiredStatus:"已完成"}, "STATUS_UNSUPPORTED");
  assert.deepEqual(await invoke(), active);
  console.log("云效本地页面通过只读预览、原生与弹层编辑、日期和状态回读、一次工时登记及变更保护。");
} finally {
  await browser.close();
}
