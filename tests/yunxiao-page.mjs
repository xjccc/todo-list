// Intercept every request before navigating. No real session, network or data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const code = readFileSync(new URL("../src-tauri/src/integrations/yunxiao_page.js", import.meta.url), "utf8").trim();
const url = "https://devops.aliyun.com/projex/project/demo/bug/task";
const taskUrl = url.replace("/bug/", "/task/");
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
  await context.route("**/*", route => [url, taskUrl].includes(route.request().url())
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
  assert.deepEqual(snapshot, {title:"验收示例",number:"TEST-123",status:"再次打开",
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
  assert.deepEqual(await invoke(effort(complete,"effortForm")),{next:"effortSubmit"});
  await dialog.evaluate(el=>el.insertAdjacentHTML("beforeend",'<div id="member"><span>登记人</span><span>成员乙</span></div>'));
  await untouched(effort(complete,"effortSubmit"),"CHANGED");
  await page.locator("#member").evaluate(el=>el.remove());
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

  // A default may differ from the header. Never select or edit it, and
  // compare live control values even when their rendered text is unchanged.
  const completedPage = markup(native.replace('value="done"', 'selected value="done"'))
    .replace('<input type="date">', '<input type="date" value="' + today + '">')
    .replace('<input type="date">', '<input type="date" value="' + tomorrow + '">');
  async function openEffort(member, body = completedPage) {
    await render(body);
    assert.deepEqual(await invoke(), complete);
    assert.deepEqual(await invoke(effort(complete)), {next:"effortForm"});
    await dialog.evaluate((el, html) => el.insertAdjacentHTML("beforeend", html), member);
  }
  const defaultMember = '<div><span>登记人</span><span id="member">成员乙</span></div>';
  await openEffort(defaultMember);
  assert.deepEqual(await invoke(effort(complete,"effortForm")), {next:"effortSubmit"});
  assert.equal(await page.locator("#member").textContent(), "成员乙");
  assert.deepEqual(await invoke(effort(complete,"effortSubmit")), sent);
  assert.deepEqual(await page.evaluate(()=>window.submissions), [1.5]);
  assert.equal((await events()).some(([,id])=>id==="member"), false);

  const radios = '<div><span>登记人</span><div><input type="radio" name="person" checked value="b">乙'
    + '<input type="radio" name="person" id="member" value="c">丙</div></div>';
  for (const [html, mutate] of [
    [radios, el => { el.checked = true; }],
    [defaultMember, el => { el.textContent = "成员丙"; }],
    [defaultMember, el => el.parentElement.remove()],
    [defaultMember, () => {
      const input = document.querySelector("#amount");
      input.replaceWith(input.cloneNode(true));
    }],
    ['<div><span>成员</span><div>成员乙<input type="hidden" id="member" value="b"></div></div>',
      el => { el.value = "c"; }],
    ['<input aria-label="成员" id="member" value="成员乙">', el => { el.value = "成员丙"; }],
    ['<select aria-label="工时归属" id="member"><option value="b">成员乙</option><option value="c">成员乙</option></select>',
      el => { el.selectedIndex = 1; }],
  ]) {
    await openEffort(html);
    assert.deepEqual(await invoke(effort(complete,"effortForm")), {next:"effortSubmit"});
    await page.locator("#member").evaluate(mutate);
    await untouched(effort(complete,"effortSubmit"), "CHANGED");
    assert.deepEqual(await page.evaluate(()=>window.submissions), []);
    assert.equal((await events()).some(([,id])=>id==="member"), false);
  }
  for (const empty of [radios.replace(' checked', ''), '<input aria-label="登记人">', '<select aria-label="成员"><option value="">请选择</option></select>']) {
    await openEffort(empty);
    await untouched(effort(complete,"effortForm"), "EFFORT_UNSUPPORTED");
  }
  await openEffort("", completedPage.replace(/<header>.*<\/header>/, ""));
  assert.deepEqual(await invoke(effort(complete,"effortForm")), {next:"effortSubmit"});
  assert.deepEqual(await invoke(effort(complete,"effortSubmit")), sent);
  assert.deepEqual(await invoke(), {...complete,effortMinutes:90});
  await openEffort(defaultMember);
  await page.locator("#amount").evaluate(el => {
    el.oninput = () => { document.querySelector("#member").textContent = "成员丙"; };
  });
  assert.deepEqual(await invoke(effort(complete,"effortForm")), {next:"effortSubmit"});
  await untouched(effort(complete,"effortSubmit"), "CHANGED");
  assert.deepEqual(await page.evaluate(()=>window.submissions), []);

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

  // A permanent navigation menu is not a status picker.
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
  assert.deepEqual(await invoke(),snapshot);
  await render(dashboard.replace('alt="成员甲"','alt="用户头像"').replace('class="avatar"','class="user-avatar"'));
  assert.deepEqual(await invoke(),snapshot);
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
  assert.deepEqual(await invoke(), snapshot);
  assert.deepEqual(await events(),[]);
  assert.deepEqual(await invoke(date(snapshot)),sent);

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
  for (const attr of ["readonly", "disabled"]) {
    await render(markup(native, '<input type="date" ' + attr + '>'));
    assert.deepEqual(await invoke(), {...snapshot, blocked:"READ_ONLY"});
    await untouched(date(snapshot), "CHANGED");
  }
  const unnamed = fullPage.replace("当前账号：成员甲", "头像");
  for (const body of [unnamed, fullPage.replace(/<header>.*<\/header>/, ""),
    fullPage.replace("</header>", '<span aria-label="当前账号：成员乙">头像</span></header>')]) {
    await render(body);
    assert.deepEqual(await invoke(), snapshot);
    assert.deepEqual(await invoke(date(snapshot)), sent);
    assert.deepEqual(await invoke(status(dated, "处理中")), sent);
    assert.deepEqual(await invoke(), active);
  }
  await render(unnamed.replace("计划完成时间", "其他字段"));
  assert.deepEqual(await invoke(), {...snapshot, blocked:"DATES"});
  await untouched(date(snapshot), "CHANGED");
  await render(unnamed.replace('id="state"', 'id="state" aria-disabled="true"'));
  assert.deepEqual(await invoke(), {...snapshot, blocked:"READ_ONLY"});
  await untouched(status(snapshot,"处理中"), "CHANGED");
  for (const login of ['<span aria-label="当前账号：未登录">头像</span>', '<button>登录</button>',
    '<form action="/login"><input type="password"></form>', '<img alt="请登录" class="user-avatar">',
    '<span class="user-name">未登录</span>']) {
    await render(unnamed.replace("</header>", login + "</header>"));
    await untouched({}, "LOGIN_REQUIRED");
    await untouched(date(snapshot), "LOGIN_REQUIRED");
  }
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
  await render();
  assert.deepEqual(await invoke(),snapshot);
  await page.locator("header span").evaluate(el=>el.setAttribute("aria-label", "当前账号：成员乙"));
  assert.deepEqual(await invoke(date(snapshot)), sent);
  await render(markup().replace("计划完成时间","其他时间"));
  assert.equal((await invoke()).blocked,"DATES");
  await render(markup().replace("0h",""));
  assert.equal((await invoke()).effortMinutes,null);
  for (const unrelated of ['<p>实际工时 2h</p>', '<span title="实际工时：2h">汇总</span>', '<div aria-label="实际工时：2h"></div>']) {
    await render(inside(unrelated).replace("0h", ""));
    assert.equal((await invoke()).effortMinutes, null, "工时字段外的文字不能补足缺失的合计");
    await untouched(date({...snapshot, effortMinutes:120}), "CHANGED");
    assert.deepEqual(await events(), []);
  }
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
  await untouched(status(active, "进行中"), "INVALID");
  await untouched({ ...date(active, "plannedFinish"), date:"2026-12-28" }, "INVALID");
  await render();
  await page.locator("#finish input").fill("2026-12-28");
  await untouched(date(await invoke()), "INVALID");
  await render();
  await page.locator("#start input").fill("2026-12-20");
  await untouched({ ...date(await invoke()), legacy:true }, "INVALID");
  await render(markup().replace("缺陷", "任务"));
  await untouched({}, "NOT_FOUND");
  await page.evaluate(address => history.replaceState(null, "", address), taskUrl);
  const task = args => ({ url:taskUrl, ...args });
  const readTask = () => invoke(task());
  for (const type of ["缺陷", "子任务", "任务组", "需求"]) {
    await render(markup().replace("缺陷", type));
    await untouched(task(), "NOT_FOUND");
    await untouched(task(status(snapshot, "处理中")), "NOT_FOUND");
  }
  const taskMarkup = state => markup(state).replace("缺陷", "任务")
    .replace("<h1>TEST-123 验收示例</h1>", '<span aria-label="任务编号">TEST-123</span>'
      + '<input aria-label="任务标题" value="验收示例">'
      + '<a href="' + url + '"><span class="workitem-title">关联缺陷</span></a>');
  for (const doing of ["进行中", "处理中"]) {
    await render(taskMarkup(native.replace("处理中", doing)).replace('<input type="date">',
      '<input type="date" value="2026-12-20">'));
    const original = { ...snapshot, plannedStart:"2026-12-20" };
    assert.deepEqual(await invoke(task({ preview:true })), { ...original, taskStart:doing });
    assert.deepEqual(await readTask(), original);
    await untouched(task(date(original)), "INVALID");
    assert.deepEqual(await invoke(task(status(original, doing))), sent);
    const started = { ...original, status:doing };
    assert.deepEqual(await readTask(), started);
    await untouched(task(date({ ...started, plannedStart:today }, "plannedFinish")), "CHANGED");
    await untouched(task({ ...date(started, "plannedFinish"), date:"2026-12-19" }), "INVALID");
    assert.deepEqual(await invoke(task(date(started, "plannedFinish"))), sent);
    const finished = { ...started, plannedFinish:tomorrow };
    assert.deepEqual(await invoke(task(status(finished, "已完成"))), sent);
    assert.deepEqual(await readTask(), { ...finished, status:"已完成" });
    assert.deepEqual(await page.evaluate(() => window.submissions), []);
  }
  const pending = native.replace("再次打开", "未开始");
  const pendingState = { ...snapshot, status:"未开始" };
  const previewTask = () => invoke(task({ preview:true }));
  await render(taskMarkup(pending));
  assert.deepEqual(await previewTask(), { ...pendingState, taskStart:"处理中" });
  assert.deepEqual(await invoke(task({ ...date(pendingState), requiredStatus:"处理中" })), sent);
  assert.deepEqual(await invoke(task(status({ ...pendingState, plannedStart:today }, "处理中"))), sent);
  assert.deepEqual(await readTask(), active);
  for (const control of [
    '<button aria-haspopup="listbox">未开始</button>',
    pending.replace("</select>", "<option>进行中</option></select>"),
    pending.replace('<option value="doing">处理中</option>', ""),
    pending.replace('value="doing"', 'disabled value="doing"'),
    pending.replace('value="doing"', 'hidden value="doing"'),
  ]) {
    await render(taskMarkup(control));
    assert.deepEqual(await previewTask(), { ...pendingState, blocked:"TASK_STATUS" });
    await untouched(task({ ...date(pendingState), requiredStatus:"处理中" }), "STATUS_UNSUPPORTED");
    await untouched(task(status(pendingState, "处理中")), "STATUS_UNSUPPORTED");
    assert.deepEqual(await events(), []);
  }
  // A task already in progress needs no transition at paste time. The visible
  // status is sufficient, even when the menu is mounted lazily on first click.
  const taskWithStart = control => taskMarkup(control).replace('<input type="date">', '<input type="date" value="2026-12-29">');
  const finishRequest = task({ ...date(active, "plannedFinish"), requiredStatus:"已完成" });
  for (const control of [
    '<button aria-haspopup="listbox">处理中</button>',
    '<span style="cursor:pointer">处理中</span>',
    '<div role="combobox" aria-expanded="false">处理中</div>',
    '<button class="next-menu-btn" aria-haspopup="true"><span>处理中</span></button>',
  ]) {
    await render(taskWithStart(control));
    assert.deepEqual(await previewTask(), { ...active, taskStart:"处理中" });
    assert.deepEqual(await readTask(), active);
    assert.deepEqual(await events(), []);
  }
  await render(taskWithStart('<span>处理中</span>'));
  assert.deepEqual(await previewTask(), { ...active, taskStart:"处理中" });
  await untouched(finishRequest, "STATUS_UNSUPPORTED");
  await untouched(task(status(active,"已完成")), "STATUS_UNSUPPORTED");
  assert.deepEqual(await events(), []);
  await render(taskMarkup('<span>处理中</span>'));
  assert.equal((await previewTask()).blocked, "TASK_STATUS");
  const disabledDone = pending.replace('value="doing"', 'selected value="doing"').replace('value="done"','disabled value="done"');
  await render(taskWithStart(disabledDone));
  assert.deepEqual(await previewTask(), { ...active, taskStart:"处理中" });
  await untouched(finishRequest, "STATUS_UNSUPPORTED");
  await untouched(task(status(active,"已完成")), "STATUS_UNSUPPORTED");
  for (const control of [
    '<button disabled>处理中</button>', '<span aria-readonly="true">处理中</span>',
    '<button aria-haspopup="true" class="next-disabled">处理中</button>',
    '<button>处理中</button><button aria-label="其他操作"></button>',
    '<button aria-haspopup="true">待验收</button>',
  ]) {
    await render(taskWithStart(control));
    assert.ok((await previewTask()).blocked);
    assert.deepEqual(await events(), []);
  }
  await render(taskWithStart('<button>已取消</button>'));
  assert.equal((await previewTask()).blocked, "TASK_CANCELLED");
  await render(taskWithStart('<button>已完成</button>'));
  assert.deepEqual(await previewTask(), { ...active, status:"已完成" });

  const renderTaskMenu = async (label, options) => {
    const button = '<button id="workflow" aria-haspopup="menu" aria-controls="choices" aria-expanded="false">' + label + '</button>';
    await render(label === "待处理" ? taskMarkup(button) : taskWithStart(button));
    await page.evaluate(html => {
      const trigger = document.getElementById("workflow");
      trigger.onclick = () => {
        const close = () => {
          document.getElementById("choices").remove();
          trigger.setAttribute("aria-expanded", "false");
        };
        if (document.getElementById("choices")) return close();
        trigger.setAttribute("aria-expanded", "true");
        document.body.insertAdjacentHTML("beforeend", '<div role="menu" id="choices">' + html + '</div>');
        for (const item of document.querySelectorAll("#choices > *")) item.onclick = () => {
          trigger.textContent = item.querySelector("span")?.textContent || item.textContent;
          close();
        };
      };
    }, options);
  };
  const doneOption = '<div role="menuitem" id="finishTask">已完成</div>';
  const checkFinish = { ...finishRequest, phase:"checkStatus" };
  const dateReady = { ...finishRequest, phase:"dateReady" };
  for (const [options, reason] of [
    [doneOption + doneOption, "AMBIGUOUS"],
    ['<div role="menuitem">部分已完成</div>', "STATUS_UNSUPPORTED"],
    ['<div role="option" aria-disabled="true">已完成</div>', "BLOCKED"],
    ['<div role="option" data-workitem-id="other">已完成</div>', "CHANGED"],
  ]) {
    await renderTaskMenu("处理中", options);
    assert.deepEqual(await invoke(finishRequest), { next:"checkStatus" });
    await untouched(checkFinish, reason);
    assert.equal(await page.locator("#finish input").inputValue(), "");
    assert.equal(await page.locator("#workflow").textContent(), "处理中");
  }
  await renderTaskMenu("处理中", doneOption);
  await untouched(dateReady, "CHANGED");
  assert.deepEqual(await invoke(finishRequest), { next:"checkStatus" });
  await untouched(task(status(active,"已完成","statusOption")), "CHANGED");
  assert.deepEqual(await invoke(checkFinish), { next:"dateReady" });
  assert.deepEqual(await invoke(dateReady), sent);
  await untouched(dateReady, "CHANGED");
  const finishing = { ...active, plannedFinish:tomorrow };
  assert.deepEqual(await readTask(), finishing);
  assert.deepEqual(await invoke(task(status(finishing,"已完成"))), { next:"statusOption" });
  assert.deepEqual(await invoke(task(status(finishing,"已完成","statusOption"))), sent);
  assert.deepEqual(await readTask(), { ...finishing, status:"已完成" });
  assert.equal((await events()).filter(([type,id]) => type === "click" && id === "finishTask").length, 1);

  // A non-native date picker adds a third phase after checking and closing
  // the status menu. Keep the original start, even when both dates are past.
  await renderTaskMenu("处理中", doneOption);
  await page.evaluate(() => {
    document.querySelector("#start input").value = "2026-12-22";
    const finish = document.getElementById("finish");
    finish.innerHTML = '<button aria-controls="calendar">2026-12-22</button>';
    finish.firstChild.onclick = () => {
      document.body.insertAdjacentHTML("beforeend", '<div role="grid" id="calendar"><button title="2026-12-30">30</button></div>');
      document.querySelector("#calendar button").onclick = () => {
        finish.firstChild.textContent = "2026-12-30";
        document.getElementById("calendar").remove();
      };
    };
  });
  const past = { ...active, plannedStart:"2026-12-22", plannedFinish:"2026-12-22" };
  assert.deepEqual(await previewTask(), { ...past, taskStart:"处理中" });
  assert.deepEqual(await events(), []);
  const finishDate = phase => ({ ...finishRequest, expected:past, phase });
  assert.deepEqual(await invoke(finishDate()), { next:"checkStatus" });
  assert.deepEqual(await invoke(finishDate("checkStatus")), { next:"dateReady" });
  assert.deepEqual(await invoke(finishDate("dateReady")), { next:"dateOption" });
  assert.deepEqual(await invoke(finishDate("dateOption")), sent);
  assert.deepEqual(await readTask(), { ...past, plannedFinish:tomorrow });

  const doingOption = '<li class="next-menu-item" role="option"><span class="projex-color-tag-workitemStatus">处理中</span><small>可流转</small></li>';
  const waiting = { ...pendingState, status:"待处理" };
  await renderTaskMenu("待处理", doingOption);
  assert.deepEqual(await previewTask(), { ...waiting, taskStart:"处理中" });
  assert.deepEqual(await events(), []);
  assert.deepEqual(await invoke(task(status(waiting,"处理中"))), { next:"statusOption" });
  assert.deepEqual(await invoke(task(status(waiting,"处理中","statusOption"))), sent);
  assert.deepEqual(await readTask(), { ...waiting, status:"处理中" });
  await renderTaskMenu("待处理", doingOption + '<div role="option">进行中</div>');
  assert.deepEqual(await invoke(task(status(waiting,"处理中"))), { next:"statusOption" });
  await untouched(task(status(waiting,"处理中","statusOption")), "AMBIGUOUS");
  await renderTaskMenu("进行中", doneOption);
  const ongoing = { ...active, status:"进行中" };
  assert.deepEqual(await previewTask(), { ...ongoing, taskStart:"进行中" });
  assert.deepEqual(await invoke(task(status(ongoing,"已完成"))), { next:"statusOption" });
  await page.locator("#workflow").evaluate(el => el.replaceWith(el.cloneNode(true)));
  await untouched(task(status(ongoing,"已完成","statusOption")), "CHANGED");

  // Detached menus without aria-controls must be attributable to the task.
  const live = '<button aria-haspopup="true" id="realMenu" class="next-menu-btn">处理中</button>';
  await render(taskWithStart(live));
  assert.deepEqual(await previewTask(), { ...active, taskStart:"处理中" });
  const finishTask = phase => task(status(active, "已完成", phase));
  assert.deepEqual(await invoke(finishTask()), { next:"statusOption" });
  assert.deepEqual(await invoke(finishTask("statusOption")), { wait:true });
  await page.evaluate(html => document.body.insertAdjacentHTML("beforeend", '<div role="menu">' + html + '</div>'), doneOption);
  await untouched(finishTask("statusOption"), "CHANGED");
  await page.locator('[role=menu]').evaluate(el => el.remove());
  await page.evaluate(() => {
    document.body.insertAdjacentHTML("beforeend", '<div class="next-overlay-inner"><ul class="next-menu"><li role="option" class="next-menu-item"><span class="projex-color-tag-workitemStatus">已完成</span></li></ul></div>');
  });
  assert.deepEqual(await invoke(finishTask("statusOption")), sent);
  await renderTaskMenu("处理中", doneOption);
  await untouched(task(date(active,"plannedFinish")), "STATUS_UNSUPPORTED");
  assert.deepEqual(await invoke(finishRequest), { next:"checkStatus" });
  await page.locator("#workflow").evaluate(el => el.textContent = "已取消");
  await untouched(checkFinish, "CHANGED");
  assert.equal(await page.locator("#finish input").inputValue(), "");

  // Single-field approval does not authorize a lifecycle transition or vice versa.
  const single = args => task({ ...args, singleField:true });
  const trigger = '<button class="next-menu-btn" aria-haspopup="true" id="trigger">未开始</button>';
  const statusEntry = '<li role="option" class="next-menu-item"><span class="projex-color-tag-workitemStatus">待验收</span><small>可流转</small></li>';
  const choose = phase => single(status(pendingState, "待验收", phase));
  const chooseOption = choose("statusOption");
  await render(taskMarkup(trigger));
  assert.deepEqual(await readTask(), pendingState);
  assert.deepEqual(await previewTask(), { ...pendingState, blocked:"TASK_STATUS" });
  await untouched(task(status(pendingState, "处理中")), "STATUS_UNSUPPORTED");
  await untouched(chooseOption, "CHANGED");
  assert.deepEqual(await events(), []);
  assert.deepEqual(await invoke(choose()), { next:"statusOption" });
  assert.deepEqual(await invoke(chooseOption), { wait:true });
  await page.evaluate(html => {
    document.body.insertAdjacentHTML("beforeend", '<div class="next-overlay-inner"><ul class="next-menu">' + html + html + '</ul></div>');
  }, statusEntry);
  await untouched(chooseOption, "AMBIGUOUS");
  await page.locator("li").last().evaluate(el => el.remove());
  await page.locator(".next-overlay-inner").evaluate(el => { el.dataset.workitemId = "other"; });
  await untouched(chooseOption, "CHANGED");
  await page.locator(".next-overlay-inner").evaluate(el => { delete el.dataset.workitemId; });
  await page.locator("li span").evaluate(el => { el.textContent = "待验收中"; });
  await untouched(chooseOption, "STATUS_UNSUPPORTED");
  await page.locator("li span").evaluate(el => { el.textContent = "待验收"; });
  await untouched({ ...chooseOption, status:"其他" }, "CHANGED");
  await untouched({ ...chooseOption, expected:{ ...pendingState, effortMinutes:1 } }, "CHANGED");
  await page.locator("#trigger").evaluate(el => { el.disabled = true; });
  await untouched(chooseOption, "BLOCKED");
  await page.locator("#trigger").evaluate(el => { el.disabled = false; });
  await page.locator("li").evaluate(el => el.setAttribute("aria-disabled", "true"));
  await untouched(chooseOption, "BLOCKED");
  await page.locator("li").evaluate(el => el.removeAttribute("aria-disabled"));
  // A blocked option consumed the attempt. A new approval must open a fresh menu.
  await untouched(chooseOption, "CHANGED");
  await page.locator(".next-overlay-inner").evaluate(el => el.remove());
  assert.deepEqual(await invoke(choose()), { next:"statusOption" });
  await page.locator("#trigger").evaluate(el => el.replaceWith(el.cloneNode(true)));
  await untouched(chooseOption, "CHANGED");
  await page.locator("#trigger").evaluate((el, html) => {
    el.onclick = () => {
      document.body.insertAdjacentHTML("beforeend", '<div class="next-overlay-inner"><ul class="next-menu">' + html + '</ul></div>');
      document.querySelector("li").onclick = () => {
        el.textContent = "待验收";
        document.querySelector(".next-overlay-inner").remove();
      };
    };
  }, statusEntry);
  assert.deepEqual(await invoke(choose()), { next:"statusOption" });
  assert.deepEqual(await invoke(chooseOption), sent);
  assert.deepEqual(await readTask(), { ...pendingState, status:"待验收" });
  await untouched(chooseOption, "CHANGED");

  await render(taskMarkup(pending));
  assert.deepEqual(await invoke(single(status(pendingState, "已完成"))), sent);
  const closed = { ...pendingState, status:"已完成" };
  assert.deepEqual(await readTask(), closed);
  assert.deepEqual(await invoke(single(date(closed, "plannedFinish"))), sent);
  const withFinish = { ...closed, plannedFinish:tomorrow };
  await untouched(single({ ...date(withFinish), date:"2026-12-31" }), "INVALID");
  assert.deepEqual(await invoke(single(date(withFinish))), sent);
  assert.deepEqual(await readTask(), complete);
  assert.deepEqual(await invoke(single({ ...date(complete), date:tomorrow })), sent);
  const changedStart = { ...complete, plannedStart:tomorrow };
  await untouched(single({ ...date(changedStart, "plannedFinish"), date:today }), "INVALID");
  assert.deepEqual(await readTask(), changedStart);

  await render(taskMarkup(trigger));
  const register = phase => single({ ...effort(pendingState, phase), date:today });
  await untouched(task(effort(pendingState)), "EFFORT_UNSUPPORTED");
  assert.deepEqual(await invoke(register()), { next:"effortForm" });
  await page.locator("#when").evaluate(el => { el.readOnly = true; });
  await untouched(register("effortForm"), "BLOCKED");
  await page.locator("#when").evaluate(el => { el.readOnly = false; });
  assert.deepEqual(await invoke(register("effortForm")), { next:"effortSubmit" });
  assert.equal(await page.locator("#when").inputValue(), today);
  await changeWhen(tomorrow);
  await untouched(register("effortSubmit"), "EFFORT_UNSUPPORTED");
  await changeWhen(today);
  assert.deepEqual(await invoke(register("effortSubmit")), sent);
  assert.deepEqual(await readTask(), { ...pendingState, effortMinutes:90 });
  await untouched(register("effortSubmit"), "CHANGED");
  assert.deepEqual(await page.evaluate(() => window.submissions), [1.5]);
  // Requirements can only be changed through manually confirmed edits.
  const reqUrl = url.replace("/bug/", "/req/");
  const req = args => ({ url:reqUrl, ...args });
  await page.evaluate(address => history.replaceState(null, "", address), reqUrl);
  for (const type of ["任务", "缺陷", "无关需求", "产品类需求说明"]) {
    await render(markup().replace("缺陷", type));
    await untouched(req(), "NOT_FOUND");
    await untouched(req({ ...status(snapshot, "待开发"), singleField:true }), "NOT_FOUND");
  }
  const reqMarkup = markup(trigger.replace("未开始","待处理")).replace("缺陷", "产品类需求")
    .replace("<h1>TEST-123 验收示例</h1>", '<span aria-label="需求编号">TEST-123</span><input aria-label="需求标题" value="验收示例">');
  await render(reqMarkup);
  const initialReq = { ...snapshot, status:"待处理" };
  assert.deepEqual(await invoke(req()), initialReq);
  await untouched(req({preview:true}), "INVALID");
  await untouched(req(status(initialReq, "处理中")), "INVALID");
  await untouched(req(date(initialReq)), "INVALID");
  await untouched(task(), "CHANGED");
  await page.locator("#trigger").evaluate((el, html) => {
    el.onclick = () => {
      document.body.insertAdjacentHTML("beforeend", '<div class="next-overlay-inner"><ul class="next-menu">' + html + '</ul></div>');
      document.querySelector("li").onclick = () => {
        el.textContent = "待开发";
        document.querySelector(".next-overlay-inner").remove();
      };
    };
  }, statusEntry.replace("待验收","待开发"));
  const editReq = args => req({ ...args, singleField:true });
  assert.deepEqual(await invoke(editReq(status(initialReq, "待开发"))), { next:"statusOption" });
  assert.deepEqual(await invoke(editReq(status(initialReq, "待开发", "statusOption"))), sent);
  const reqState = { ...initialReq, status:"待开发" };
  assert.deepEqual(await invoke(req()), reqState);
  await untouched(editReq(date(initialReq)), "CHANGED");
  assert.deepEqual(await invoke(editReq(date(reqState))), sent);
  const reqDates = { ...reqState, plannedStart:today };
  assert.deepEqual(await invoke(editReq({ ...date(reqDates, "plannedFinish"), date:today })), sent);
  assert.deepEqual(await invoke(req()), { ...reqDates, plannedFinish:today });
  assert.deepEqual(await page.evaluate(() => window.submissions), []);
  await render(reqMarkup + '<div class="next-dialog" role="dialog">登录态已过期，请重新登录<button>重新登录</button></div>');
  await untouched(req(), "LOGIN_REQUIRED");
  await untouched(editReq(status(initialReq, "待开发")), "LOGIN_REQUIRED");
  for (const invalid of ["disabled", "extra", "other", ""]) {
    await render(reqMarkup);
    await page.locator("#trigger").evaluate((trigger, invalid) => {
      trigger.onclick = () => {
        trigger.setAttribute("aria-expanded","true");
        document.body.insertAdjacentHTML("beforeend", '<div class="next-overlay-inner"><ul class="next-menu" role="listbox"><li class="next-menu-item" role="option"><div role="button" class="projex-color-tag-workitemStatus" aria-disabled="false"><span>待开发</span></div></li></ul></div>');
        const tag = document.querySelector(".projex-color-tag-workitemStatus");
        if (invalid==="disabled") tag.setAttribute("aria-disabled","true");
        if (invalid==="extra") tag.insertAdjacentHTML("afterend",'<div role="button">其他</div>');
        if (invalid==="other") tag.parentNode.insertAdjacentHTML("beforeend", "另一操作");
        tag.onclick = () => {
          trigger.textContent="待开发";
          document.querySelector(".next-overlay-inner").remove();
        };
      };
    },invalid);
    assert.deepEqual(await invoke(editReq(status(initialReq,"待开发"))),{next:"statusOption"});
    const select=editReq(status(initialReq,"待开发","statusOption"));
    if (invalid) await untouched(select, invalid==="extra" ? "AMBIGUOUS" : "BLOCKED");
    else {
      assert.deepEqual(await invoke(select),sent);
      assert.deepEqual(await invoke(req()),reqState);
    }
  }
  await render(reqMarkup.replace('data-workitem-id="task"', 'data-workitem-id="other"'));
  await untouched(req(), "CHANGED");
  console.log("云效隔离页面通过联动保护、单字段状态菜单、计划日期和默认成员工时登记检查。");
} finally {
  await browser.close();
}
