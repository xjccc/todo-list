import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { installDesktopFixture } from "./desktop-fixture.mjs";

const port = Number(process.env.TODO_TEST_PORT || 1436);
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { stdio: "inherit" });
const base = `http://127.0.0.1:${port}`;
let browser;
const blossomPrompt = "粉色樱花从屏幕上方飘落到屏幕底部，半秒后金色星光亮起，持续 3 秒";
const blossomScene = {effect:"scene",duration:3,layers:[
  {shape:"petal",motion:"fall",color:"#ff83b5",count:48,size:7,x:50,y:50,spread:100,delay:0},
  {shape:"spark",motion:"pulse",color:"#ffde86",count:32,size:4,x:50,y:50,spread:90,delay:0.5},
]};

async function ready() {
  for (let i = 0; i < 50; i++) {
    if (await fetch(base).then((response) => response.ok).catch(() => false)) return;
    await sleep(200);
  }
  throw Error("Vite did not become ready");
}

async function settled(page) {
  await page.getByText("本机保存 · 无需联网", { exact: true }).waitFor({state:"attached"});
}

function combo(scope, name) {
  return scope.getByRole("combobox", {name, exact:true});
}

async function openCombo(trigger) {
  const page = trigger.page();
  const list = page.getByRole("listbox");
  assert.equal(await page.locator("select").count(), 0, "下拉控件不应保留原生 select");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await trigger.click();
  await list.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.ok(await trigger.evaluate(el => document.activeElement === el));
  const selected = list.getByRole("option", {selected:true});
  assert.equal(await selected.getAttribute("data-value"), await trigger.getAttribute("value"));
  return list;
}

async function assertComboClosed(trigger) {
  await trigger.page().getByRole("listbox").waitFor({state:"hidden"});
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
}

async function choose(trigger, value) {
  const list = await openCombo(trigger);
  await list.locator(`[role="option"][data-value="${value}"]`).click();
  await assertComboClosed(trigger);
  assert.equal(await trigger.getAttribute("value"), String(value));
}

async function choosePreset(trigger, label) {
  const list = await openCombo(trigger);
  await list.getByRole("option").filter({hasText:label}).click();
  await assertComboClosed(trigger);
  assert.equal(await trigger.locator(".select-title").innerText(), label);
}

async function add(page, name) {
  const input = page.getByRole("textbox", { name: "添加待办", exact: true });
  await input.fill(name);
  await input.press("Enter");
  await settled(page);
  assert.equal(await input.inputValue(), "");
  assert.equal(await input.evaluate((node) => document.activeElement === node), true);
}

function contrastCheck(page, behind) {
  return page.locator(".todo").evaluate((node, behind) => {
    // Resolve modern CSS color() as well as rgb/rgba, then composite sampled
    // foreground alpha with the actual ancestor backgrounds. Non-solid native
    // wallpaper itself is not simulated: behind is a deliberately worst-case
    // black/white canvas, and real material fidelity needs OS verification.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently:true });
    const rgba = value => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r,g,b,a] = context.getImageData(0,0,1,1).data;
      return [r,g,b,a/255];
    };
    const mix = (foreground, background) => background.map((value, i) => value * (1 - (foreground[3] ?? 1)) + foreground[i] * (foreground[3] ?? 1));
    function background(element) {
      const layers = [];
      for (let current = element; current; current = current.parentElement) {
        layers.unshift(rgba(getComputedStyle(current).backgroundColor));
      }
      return layers.reduce((color, layer) => mix(layer, color), [behind, behind, behind]);
    }
    const luminance = (rgb) => rgb.slice(0, 3).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
    const contrast = (fg, bg) => {
      const a = luminance(mix(fg,bg)), b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const results = {};
    for (const selector of ["h1", ".tabs .selected", ".tabs button:not(.selected)", ".new-task input", ".new-task .date-button", ".task-title", ".date-button.overdue", ".footer", ".heading time", ".completed-toggle"]) {
      const element = node.querySelector(selector);
      results[selector] = contrast(rgba(getComputedStyle(element, selector === ".new-task input" ? "::placeholder" : null).color), background(element));
    }
    const checkbox = node.querySelector(".task-check");
    return { text: results, checkbox: contrast(rgba(getComputedStyle(checkbox).borderTopColor), background(checkbox)) };
  }, behind);
}

async function testNarrowList() {
  const page = await browser.newPage({viewport:{width:320,height:460},timezoneId:"Asia/Shanghai"});
  const tasks = Array.from({length:124}, (_, i) => ({
    id:String(i), title:i ? "准备周会材料" : "确认印刷样张", priority:i ? "normal" : "high",
    dueDate:"2026-12-21", dueTime:"16:00", completed:false, createdOrder:i + 1,
  }));
  await page.addInitScript(installDesktopFixture, tasks);
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.goto(base);
  await settled(page);
  for (const width of [320, 360, 320]) {
    await page.setViewportSize({width,height:460});
    for (const name of ["全部 124", "今天 124", "跟进 0"]) {
      const tab = page.getByRole("button",{ name, exact:true });
      assert.ok(await tab.evaluate(el => {
        const box = el.getBoundingClientRect();
        const count = el.querySelector("span").getBoundingClientRect();
        return el.scrollWidth <= el.clientWidth && count.left >= box.left && count.right <= box.right;
      }), name);
    }
    assert.ok(await page.locator('[data-task-id="0"]').evaluate(row => {
      const title = row.querySelector(".task-title").getBoundingClientRect();
      const date = row.querySelector(".date-button").getBoundingClientRect();
      const star = row.querySelector(".star-task").getBoundingClientRect();
      return title.height < 32 && title.bottom <= date.top && title.right <= star.left &&
        date.right <= row.getBoundingClientRect().right;
    }));
  }
  await page.close();
}

async function testSelectPlacement() {
  const page = await browser.newPage({viewport:{width:320,height:340}, colorScheme:"dark"});
  await page.addInitScript(installDesktopFixture, []);
  await page.goto(base);
  await settled(page);
  for (const name of ["更多设置", "应用设置", "AI 助手", "新增服务商"]) {
    await page.getByRole("button", {name, exact:true}).click();
  }
  const preset = combo(page, "快速选用接口");
  const original = await preset.getAttribute("value");
  await preset.press("Enter");
  const menu = page.getByRole("listbox");
  await menu.waitFor();
  for (const [width, height] of [[320,340], [360,460], [320,340]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = await menu.boundingBox();
    const anchor = await preset.boundingBox();
    assert.ok(box.y >= 40 && box.y + box.height <= height - 8 && box.x >= 8 && box.x + box.width <= width - 8,
      "下拉菜单应避开 macOS 标题栏和窗口边缘 " + JSON.stringify(box));
    assert.ok(box.y >= anchor.y + anchor.height || box.y + box.height <= anchor.y);
    await preset.press("End");
    const last = menu.getByRole("option").last();
    assert.equal(await preset.getAttribute("aria-activedescendant"), await last.getAttribute("id"));
    const row = await last.boundingBox();
    assert.ok(row.y >= box.y && row.y + row.height <= box.y + box.height + 1);
  }
  const hover = menu.getByRole("option", {name:"硅基流动",exact:true});
  await hover.hover();
  assert.equal(await preset.getAttribute("aria-activedescendant"), await hover.getAttribute("id"));
  await preset.press("Home");
  assert.equal(await preset.getAttribute("aria-activedescendant"), await menu.getByRole("option", {name:"DeepSeek",exact:true}).getAttribute("id"));
  await preset.press("Escape");
  await assertComboClosed(preset);
  assert.ok(await preset.evaluate(node => node === document.activeElement));
  assert.equal(await preset.getAttribute("value"), original);
  assert.equal(await page.evaluate(() => window.todoFixture.aiCalls.length), 0);
  await page.close();
}

async function testPolishedSurfaces() {
  for (const [width, colorScheme] of [[360,"light"],[320,"dark"],[320,"light"],[360,"dark"]]) {
    const page=await browser.newPage({viewport:{width,height:460},colorScheme,timezoneId:"Asia/Shanghai"});
    const profileName = width === 320 ? "项目评审与待办识别专用服务商".repeat(3) : "DeepSeek";
    await page.addInitScript(installDesktopFixture,{material:"liquidGlass",profileName,tasks:[
      {id:"polish-a",title:"整理设计评审材料",dueDate:"2026-12-22",completed:false,createdOrder:1,priority:"high"},
      {id:"polish-b",title:"准备明天的会议与本周清单",dueDate:"2026-12-23",completed:false,createdOrder:2,priority:"normal"},
      {id:"polish-c",title:"确认旧任务",dueDate:null,completed:true,createdOrder:3,priority:"normal"}
    ]});
    await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
    await page.goto(base);await settled(page);
    await page.locator(".todo[data-material='liquidGlass']").waitFor();
    const controls=await page.locator(".header .controls button").evaluateAll(buttons=>buttons.map(button=>{
      const rect=button.getBoundingClientRect();
      return [button.title,Math.round(innerWidth-rect.x-rect.width/2),rect.y+rect.height/2];
    }));
    assert.deepEqual(controls,[["提醒中心与免打扰",128,16],["缩为悬浮窗 (⌘⌥S)",94,16],["置顶",60,16],["更多设置",26,16]]);
    const fills=await page.locator(".todo,.tabs .selected,.new-task").evaluateAll(nodes=>
      nodes.map(node=>getComputedStyle(node).backgroundColor.match(/[\d.]+/g).slice(0,3).map(Number)));
    assert.ok(fills.every(([r,g,b])=>r<=g && g<=b && b-r<=30),"cool neutral surfaces, legible controls");
    assert.equal(await page.locator(".heading img, .tabs svg").count(), 0);
    assert.equal(await page.getByRole("heading", {level:1}).innerText(), "待办清单");
    const title=page.getByRole("button",{name:"修改：整理设计评审材料",exact:true});
    const before=await title.evaluate(node=>({background:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color,width:node.getBoundingClientRect().width}));
    await title.hover();
    await page.waitForFunction(({background,color})=>{
      const node=document.querySelector('[aria-label="修改：整理设计评审材料"]');
      const style=getComputedStyle(node);
      return style.backgroundColor!==background||style.color!==color;
    },before);
    assert.equal(await title.evaluate(node=>node.getBoundingClientRect().width),before.width);
    await page.mouse.move(1,1);
    const check=page.getByRole("checkbox",{name:"完成：整理设计评审材料",exact:true});
    await check.focus(); await page.keyboard.press("Tab");
    assert.equal(await title.evaluate(node=>node===document.activeElement),true);
    assert.equal(await title.evaluate(node=>{
      const style=getComputedStyle(node);
      return node.matches(":focus-visible")&&style.outlineStyle!=="none"&&parseFloat(style.outlineWidth)>=2;
    }),true);
    assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
    const capture = async name => {
      if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png",`-${name}-${colorScheme}-${width}.png`)});
    };
    await capture("polished-focus");
    await title.evaluate(node=>node.blur());
    if(process.env.TODO_SCREENSHOT) {
      await capture("polished");
      await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png",`-polished-alpha-${colorScheme}-${width}.png`),omitBackground:true});
    }
    await page.getByRole("button",{name:"更多设置"}).click();
    await page.getByRole("button",{name:"应用设置"}).click();
    const settings=page.getByRole("region",{name:"应用设置"});
    await settings.waitFor();
    const selectedMode = settings.locator('.mode-grid [aria-pressed="true"]');
    const otherMode = settings.locator('.mode-grid [aria-pressed="false"]').first();
    assert.equal(await otherMode.evaluate(el=>getComputedStyle(el).backgroundColor),"rgba(0, 0, 0, 0)");
    const modeFill = await selectedMode.evaluate(el=>getComputedStyle(el).backgroundColor);
    const saveFill = await settings.locator('.window-actions .primary').evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.notEqual(modeFill,saveFill,"窗口模式选中底色应与保存按钮区分");
    await otherMode.hover();
    const hoverFill = await otherMode.evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.notEqual(hoverFill,"rgba(0, 0, 0, 0)");
    assert.notEqual(hoverFill,modeFill);
    await selectedMode.hover();
    assert.equal(await selectedMode.evaluate(el=>getComputedStyle(el).backgroundColor),modeFill);
    await page.mouse.move(1,1);
    assert.ok(await settings.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await capture("polished-settings");
    await page.getByRole("button",{name:"AI 助手",exact:true}).click();
    const provider = combo(page, "当前服务商");
    await provider.waitFor();
    assert.equal(await provider.getAttribute("value"),"legacy");
    assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    const picker = await provider.boundingBox();
    const remove = await page.getByRole("button",{name:"删除服务商",exact:true}).boundingBox();
    assert.equal(picker.height,remove.height);
    assert.equal(picker.y,remove.y);
    assert.ok(picker.x + picker.width < remove.x);
    await capture("polished-ai");
    const providerTitle = provider.locator(".select-title");
    assert.equal(await providerTitle.innerText(), profileName);
    if (width === 320) {
      assert.ok(await providerTitle.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"));
    }
    const list = await openCombo(provider);
    assert.equal(await list.evaluate(el => getComputedStyle(el).colorScheme), colorScheme);
    assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const option = list.getByRole("option", {selected:true});
    assert.ok((await option.innerText()).includes(profileName));
    assert.ok(await option.locator(".select-title").evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), "菜单应完整显示服务商名称");
    await list.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const menu = await list.boundingBox();
    const anchor = await provider.boundingBox();
    const gap = Math.max(menu.y - anchor.y - anchor.height, anchor.y - menu.y - menu.height);
    assert.ok(Math.abs(gap - 6) < 1, "服务商菜单间距应为 6px，实际为 " + gap + "px");
    assert.ok(Math.abs(menu.x - anchor.x) < 1, "服务商菜单左边缘应对齐触发按钮");
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width && menu.y >= 0 && menu.y + menu.height <= 460);
    await capture("select-provider");
    await page.keyboard.press("Escape");
    await assertComboClosed(provider);
    assert.ok(await settings.isVisible());
    await openCombo(provider);
    await settings.locator(".panel-scroll").evaluate(el => { el.scrollTop = el.scrollHeight; });
    await assertComboClosed(provider);
    assert.equal(await provider.getAttribute("value"), "legacy");
    assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);
    await page.getByRole("button",{name:"关于",exact:true}).click();
    await page.getByText("未配置可信更新公钥").waitFor();
    const scrollArea=settings.locator(".panel-scroll");
    assert.ok(await scrollArea.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    const content=page.locator(".about-update");
    const beforeScroll=await content.boundingBox();
    const rightGap=await scrollArea.evaluate(node=>node.getBoundingClientRect().right-
      node.querySelector(".about-details").getBoundingClientRect().right);
    assert.ok(rightGap>=12,"scrollbar needs clear space beyond the section dividers");
    await capture("about");
    await page.locator(".about-details summary").click();
    const info = page.locator(".about-details details[open] p");
    await info.waitFor();
    assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth && parseFloat(getComputedStyle(el).lineHeight)>=19));
    await capture("about-expanded");
    await page.locator(".about-details summary").click();
    await scrollArea.press("End");
    await page.waitForFunction(()=>{
      const area=document.querySelector(".settings-panel .panel-scroll");
      return area.scrollTop>0 && area.querySelector(".backup-section").getBoundingClientRect().bottom<=area.getBoundingClientRect().bottom+1;
    });
    assert.equal((await content.boundingBox()).width,beforeScroll.width);
    await page.getByRole("button",{name:"关闭",exact:true}).click();
    assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
    await page.close();
  }
  console.log("PASS: polished 360/320 light/dark main/settings/AI, non-mutating hover and visible keyboard focus without horizontal overflow.");
}

async function testAppearanceLayout() {
  for (const [width, height, material] of [[360,460,"liquidGlass"], [320,460,"mica"], [320,340,"opaque"]]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: "dark" });
    page.setDefaultTimeout(5000);
    const button = name => page.getByRole("button", {name, exact:true});
    await page.addInitScript(installDesktopFixture, {material, tasks:[]});
    await page.goto(base);
    await settled(page);
    await button("更多设置").click();
    await button("应用设置").click();
    const area = page.locator(".display-scroll");
    const windows = material === "mica";
    assert.equal(await page.locator(".mode-grid button").count(),windows ? 4 : 3);
    assert.equal(await button("仅托盘 按需打开").count(),windows ? 1 : 0);
    const dock = page.getByRole("checkbox",{name:"仅在菜单栏显示"});
    assert.equal(await dock.count(),windows ? 0 : 1);
    const theme = () => page.locator(".todo").evaluate(el=>getComputedStyle(el).colorScheme);
    const heading = await page.getByRole("heading",{name:"设置",exact:true}).boundingBox();
    assert.ok(material === "mica" ? heading.x < 45 : heading.x >= 76, "native title bar inset");
    const footer = await page.locator(".settings-footer").boundingBox();
    const viewport = await area.boundingBox();
    assert.ok(viewport.y + viewport.height <= footer.y && footer.y + footer.height <= height);
    await area.evaluate(el => { el.scrollTop = 268; });
    if (height === 460) {
      await page.waitForFunction(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const view = rect(".display-scroll");
        return Math.abs(rect(".appearance-card").top - view.top) < 1
          && rect(".material-note").bottom <= view.bottom + 1
          && rect(".window-group").bottom <= view.top + 1;
      });
    } else {
      await page.locator(".material-note").scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const note = document.querySelector(".material-note").getBoundingClientRect();
        const view = document.querySelector(".display-scroll").getBoundingClientRect();
        return note.top >= view.top - 1 && note.bottom <= view.bottom + 1;
      });
    }
    assert.equal(await theme(),"dark");
    if (!windows) {
      assert.ok(await dock.isChecked());
      if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-dock-"+height+".png")});
      await dock.uncheck();
      assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.hideDock),true);
    }
    if (height === 460) {
      assert.equal(await page.locator(".appearance-card").evaluate(el=>getComputedStyle(el).scrollSnapStop),"always");
      await area.press("PageDown");
      await button("保存快捷键设置").waitFor();
      await area.press("PageUp");
      await button("保存窗口设置").waitFor();
    }
    await button("浅色").click();
    assert.equal(await theme(),"light");
    await button("不透明").click();
    assert.equal(await page.locator(".todo").getAttribute("data-material"),"opaque");
    assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.theme),"system");
    await button("关闭").click();
    await button("继续编辑").click();
    assert.equal(await theme(),"light");
    await button("关闭").click();
    await button("放弃并关闭").click();
    assert.equal(await theme(),"dark");
    assert.equal(await page.locator(".todo").getAttribute("data-material"),material);
    if (!windows) {
      await button("更多设置").click();
      await button("应用设置").click();
      assert.ok(await dock.isChecked());
      await dock.uncheck();
      await button("保存窗口设置").click();
      assert.deepEqual(await page.evaluate(()=>[window.todoFixture.prefs.display.hideDock,window.todoFixture.prefs.display.mode]),[false,"full"]);
      await button("切换到悬浮窗").click();
      await button("悬浮窗选项").click();
      await button("悬浮窗设置").click();
      assert.equal(await dock.isChecked(),false);
      await dock.check();
      await button("保存窗口设置").click();
      assert.deepEqual(await page.evaluate(()=>[window.todoFixture.prefs.display.hideDock,window.todoFixture.prefs.display.mode]),[true,"compact"]);
    }
    await page.close();
  }
  console.log("PASS: settings scrolling, footer clearance, native title inset, preview and discard.");
}

async function testQuickEntryRefresh() {
  const page=await browser.newPage({viewport:{width:360,height:460},timezoneId:"Asia/Shanghai"});
  await page.addInitScript(installDesktopFixture,[]);
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.goto(base);await settled(page);
  const before=await page.evaluate(()=>window.todoFixture.taskReads);
  await page.waitForTimeout(1200);
  assert.equal(await page.evaluate(()=>window.todoFixture.taskReads),before);
  await page.getByRole("textbox",{name:"添加待办",exact:true}).fill("未提交草稿");
  await page.evaluate(()=>{const f=window.todoFixture;f.tasks.push({id:"quick",title:"快捷新增",completed:false,dueDate:"2026-12-22",createdOrder:1,priority:"normal"});f.nextOrder=2;f.quickRevision++;});
  await page.getByRole("button",{name:"修改：快捷新增",exact:true}).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"添加待办",exact:true}).inputValue(),"未提交草稿");
  // In-flight refresh observed before a main-window write must not overwrite
  // that write even if it returns afterwards.
  await page.evaluate(()=>{const f=window.todoFixture;f.tasks.push({id:"quick2",title:"快捷第二条",completed:false,dueDate:"2026-12-22",createdOrder:2,priority:"normal"});f.nextOrder=3;f.quickRevision++;f.delayTaskRead=true;});
  await page.waitForFunction(()=>window.todoFixture.readingTasks===true);
  await page.getByRole("textbox",{name:"添加待办",exact:true}).press("Enter");
  await page.getByRole("button",{name:"修改：未提交草稿",exact:true}).waitFor();
  await page.waitForFunction(()=>window.todoFixture.readingTasks===false);
  assert.equal(await page.getByRole("button",{name:"修改：未提交草稿",exact:true}).count(),1);
  await page.getByRole("button",{name:"修改：快捷第二条",exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.length),3);
  await page.close();
  console.log("PASS: revision-only quick entry refresh, preserves unsaved draft and prevents stale snapshot after overlapping main write.");
}

async function testStaleRowActions() {
  const page = await browser.newPage({viewport:{width:320,height:460},timezoneId:"Asia/Shanghai"});
  await page.addInitScript(installDesktopFixture,[{
    id:"meeting", title:"开会", dueDate:"2026-12-26", dueTime:"15:00",
    completed:false, createdOrder:1, schedule:{repeat:{kind:"daily"}}
  }]);
  await page.goto(base);
  await settled(page);
  const button = name => page.getByRole("button",{name,exact:true});
  const editor = page.getByRole("textbox",{name:"修改任务标题"});
  const dialog = page.getByRole("dialog",{name:"其他窗口已更新这项待办"});
  const stored = () => page.evaluate(()=>window.todoFixture.tasks);
  async function editElsewhere(title) {
    await page.evaluate(value=>{
      Object.assign(window.todoFixture.tasks[0],{title:value,dueDate:"2026-12-27"});
    },title);
  }
  await button("修改：开会").click();
  await editor.fill("我的备注");
  await editElsewhere("改到明天");
  await editor.press("Enter");
  await dialog.getByText("改到明天",{exact:true}).waitFor();
  await dialog.getByText("我的备注",{exact:true}).waitFor();
  if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/rename-conflict.png"});
  assert.equal((await stored())[0].title,"改到明天");
  // Another edit while comparing versions must invalidate that choice too.
  await editElsewhere("改为电话会议");
  await button("使用我的草稿").click();
  await dialog.getByText("改为电话会议",{exact:true}).waitFor();
  await button("保留当前标题").click();
  assert.ok(await button("修改：改为电话会议").evaluate(el=>el===document.activeElement));
  await button("修改：改为电话会议").click();
  await editor.fill("我的新草稿");
  await editElsewhere("最后改期");
  await editor.press("Enter");
  await dialog.getByText("最后改期",{exact:true}).waitFor();
  await button("使用我的草稿").click();
  await button("修改：我的新草稿").waitFor();
  assert.ok(await button("修改：我的新草稿").evaluate(el=>el===document.activeElement));
  assert.equal((await stored())[0].dueDate,"2026-12-27");

  await editElsewhere("会议调整");
  await page.getByRole("checkbox",{name:"完成：我的新草稿"}).click();
  await page.getByRole("alert").filter({hasText:"其他窗口"}).waitFor();
  const current = await stored();
  assert.equal(current.length,1);
  assert.equal(current[0].completed,false);
  assert.equal(await button("重试保存").count(),0);
  // A press that spans a refresh must not transfer to the updated task.
  const check = page.getByRole("checkbox",{name:"完成：会议调整"});
  await check.hover();
  await page.mouse.down();
  await editElsewhere("电话会议");
  await page.evaluate(()=>{window.todoFixture.quickRevision++;window.dispatchEvent(new Event("focus"));});
  const updated = page.getByRole("checkbox",{name:"完成：电话会议"});
  await updated.waitFor();
  await page.mouse.up();
  assert.equal((await stored()).length,1,"releasing an old press must not advance a refreshed task");
  await updated.click();
  await settled(page);
  assert.equal((await stored()).length,2);
  await page.close();
  console.log("PASS: stale rename preserves both versions, explicit retry checks again, stale completion cannot advance recurrence.");
}

async function assertCompletedToggleReachable(toggle) {
  assert.ok(await toggle.evaluate(node => {
    const area = node.closest(".compact-scroll");
    const {x, y, width, height} = node.getBoundingClientRect();
    const center = document.elementFromPoint(x + width/2, y + height/2);
    return area.scrollTop === 0 && node.contains(center);
  }), "已完成入口在 320×148 贴条上无需滚动即可点击");
}

async function testEditCheckbox() {
  const page = await browser.newPage({ viewport: { width: 390, height: 540 }, timezoneId: "Asia/Shanghai" });
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  const checklist = [{ text: "筛选照片", done: true }];
  await page.addInitScript(installDesktopFixture, [
    { id: "a", title: "整理照片", dueDate: null, completed: false, createdOrder: 1,
      schedule: { icon: "bell", hint: "整理", checklist } },
    { id: "b", title: "给相册选封面", dueDate: null, completed: false, createdOrder: 2 },
    { id: "c", title: "检查相册", dueDate: null, completed: false, createdOrder: 3 },
  ]);
  const button = name => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "修改任务标题" });
  const calls = () => page.evaluate(() => window.todoFixture.calls.map(({operation}) => [operation.type, operation.id]));
  const completed = () => page.evaluate(() => window.todoFixture.tasks.filter(t => t.completed).map(t => t.id));
  async function edit(title = "整理旅行照片", delayed = false) {
    await page.goto(base);
    await settled(page);
    await page.evaluate(hold => {
      const ipc = window.__TAURI_INTERNALS__;
      const invoke = ipc.invoke;
      ipc.invoke = async (command, args) => {
        if (command !== "mutate_tasks" || args.operation.type !== "rename") return invoke(command, args);
        if (hold) await new Promise(resolve => { window.releaseRename = resolve; });
        await invoke(command, args);
        // Native Rename clears title-derived metadata, not the checklist.
        const task = window.todoFixture.tasks.find(t => t.id === args.operation.id);
        delete task.schedule.icon;
        delete task.schedule.hint;
        return structuredClone(window.todoFixture.tasks);
      };
    }, delayed);
    await button("修改：整理照片").click();
    await editor.waitFor();
    if (title) await editor.fill(title);
  }
  async function press(id) {
    const name = id === "a" ? "完成：整理照片" : "完成：给相册选封面";
    await page.getByRole("checkbox", { name, exact: true }).hover();
    // Keep the original coordinates even if blur reflows the list.
    await page.mouse.down();
    await sleep(40);
  }
  async function releaseRename() {
    await page.waitForFunction(() => !!window.releaseRename);
    assert.deepEqual(await calls(), [], "completion must wait for the rename");
    await page.evaluate(() => window.releaseRename());
    await settled(page);
  }

  for (const width of [390, 540]) {
    await page.setViewportSize({ width, height: 540 });
    for (const title of ["整理旅行照片", ""]) {
      for (const id of ["b", "a"]) {
        const delayed = !!title && width === 540;
        await edit(title, delayed);
        await press(id);
        await page.mouse.up();
        if (delayed) await releaseRename();
        await settled(page);
        const expected = title ? [["rename", "a"]] : [];
        assert.deepEqual(await calls(), [...expected, ["complete", id]], JSON.stringify({width, title, id}));
        assert.deepEqual(await completed(), [id]);
        assert.equal(await page.evaluate(() => window.todoFixture.tasks[0].title), title || "整理照片");
        if (title) assert.deepEqual(await page.evaluate(() => window.todoFixture.tasks[0].schedule), { checklist });
        await button("已完成 1").waitFor();
      }
    }
  }

  // The old checkbox's location can belong to the next row immediately
  // after completion. Consecutive real clicks must not complete that row.
  for (const separateClicks of [false, true]) {
    await edit();
    const box = await page.getByRole("checkbox", { name: "完成：整理照片", exact: true }).boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (separateClicks) {
      // Exercise a second independent native click even if its click count
      // resets when the original checkbox is replaced.
      await page.mouse.click(x, y);
      await page.waitForFunction(() => window.todoFixture.tasks[0].completed);
      await page.mouse.click(x, y);
    } else {
      await page.mouse.dblclick(x, y, { delay: 20 });
    }
    await settled(page);
    assert.deepEqual(await calls(), [["rename", "a"], ["complete", "a"]]);
    assert.deepEqual(await completed(), ["a"]);
    // A genuinely different location remains immediately usable.
    await page.getByRole("checkbox", { name: "完成：检查相册", exact: true }).click();
    await settled(page);
    assert.deepEqual(await calls(), [["rename", "a"], ["complete", "a"], ["complete", "c"]]);
    assert.deepEqual(await completed(), ["a", "c"]);
  }

  await edit();
  await press("b");
  await page.mouse.move(5, 5);
  await page.mouse.up();
  assert.deepEqual(await calls(), []);
  await editor.dispatchEvent("compositionstart");
  for (const key of ["Enter", "Escape"]) {
    await editor.dispatchEvent("keydown", { key, bubbles: true, isComposing: true, keyCode: 229 });
  }
  assert.equal(await editor.inputValue(), "整理旅行照片");
  await editor.dispatchEvent("compositionend");
  await editor.press("Escape");
  await button("修改：整理照片").waitFor();
  assert.deepEqual(await calls(), []);

  await edit("整理旅行照片", true);
  await press("b");
  await page.mouse.up();
  await page.waitForFunction(() => !!window.releaseRename);
  await page.keyboard.press("Escape");
  await releaseRename();
  assert.deepEqual(await calls(), [["rename", "a"]]);
  assert.deepEqual(await completed(), []);

  // Same ID and title, but the target has changed in the returned snapshot.
  await edit("整理旅行照片", true);
  await press("b");
  await page.mouse.up();
  await page.evaluate(() => { window.todoFixture.tasks[1].priority = "high"; });
  await releaseRename();
  assert.deepEqual(await calls(), [["rename", "a"]]);
  assert.deepEqual(await completed(), []);

  await edit();
  await page.evaluate(() => { window.todoFixture.tasks[0].title = "其他窗口的修改"; });
  await press("b");
  await page.mouse.up();
  await button("保留当前标题").click();
  await settled(page);
  assert.deepEqual(await calls(), [["rename", "a"]]);
  assert.deepEqual(await completed(), []);

  // A lost reply authorizes retry of the rename receipt only, not a later tick.
  await edit();
  await page.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await press("b");
  await page.mouse.up();
  await button("重试保存").click();
  await settled(page);
  assert.deepEqual(await calls(), [["rename", "a"], ["rename", "a"]]);
  assert.equal(await page.evaluate(() => new Set(window.todoFixture.calls.map(c => c.operationId)).size), 1);
  assert.deepEqual(await completed(), []);
  await page.close();
  console.log("PASS: edit then check once, preserving cancellation, IME, conflicts and rename-only retry.");
}

async function testRealWindowFeedback() {
  const page=await browser.newPage({viewport:{width:360,height:460},colorScheme:"light",timezoneId:"Asia/Shanghai"});
  await page.addInitScript(installDesktopFixture,{material:"liquidGlass",tasks:[
    {id:"a",title:"安排周末出游",dueDate:"2026-12-22",completed:false,createdOrder:1,priority:"high"},
    {id:"b",title:"查找喜欢的绘本",dueDate:null,completed:false,createdOrder:2,priority:"normal"},
    {id:"c",title:"整理旅行照片",dueDate:"2026-12-21",completed:true,createdOrder:3,priority:"normal"},
  ]});
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.goto(base); await settled(page);
  const row=page.locator('[data-task-id="a"]');
  const trigger=page.getByRole("button",{name:"调整日期 安排周末出游：今天",exact:true});
  const height=await row.evaluate(node=>node.getBoundingClientRect().height);
  await trigger.click();
  let panel=page.getByRole("dialog",{name:"选择日期"});
  await panel.waitFor();
  assert.equal(await panel.evaluate(node => getComputedStyle(node).opacity), "1", "日历打开时不透出任务文字");
  const columns = selector => panel.locator(selector).evaluateAll(buttons =>
    buttons.map(button => [button.offsetLeft, button.offsetWidth]));
  const shortcuts = await columns(".calendar-shortcuts button");
  assert.equal(shortcuts.length, 4);
  assert.deepEqual(await columns(".reschedule button"), shortcuts, "两排快捷日期按钮应按列对齐");
  assert.equal(await row.evaluate(node=>node.getBoundingClientRect().height),height);
  assert.ok(await panel.evaluate(node=>{const r=node.getBoundingClientRect();return getComputedStyle(node).position==="fixed" && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight;}));
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-calendar.png")});
  await page.keyboard.press("Escape");await panel.waitFor({state:"detached"});
  assert.equal(await trigger.evaluate(node=>node===document.activeElement),true);
  const draftDate = page.locator(".new-task .date-button");
  for (const [day, arrow, disabled] of [["0001-01-01","ArrowLeft","上个月"],["9999-12-31","ArrowRight","下个月"]]) {
    await draftDate.click();
    await page.getByRole("button",{name:"输入日期",exact:true}).click();
    const input=page.getByLabel("指定日期",{exact:true});
    await input.fill("10000-01-01");
    assert.ok(await page.getByRole("button",{name:"确定",exact:true}).isDisabled());
    await input.fill(day);
    await page.getByRole("button",{name:"确定",exact:true}).click();
    await draftDate.press("Enter");
    assert.ok(await page.getByRole("button",{name:disabled}).isDisabled());
    await page.keyboard.press(arrow);
    assert.ok(await panel.getByRole("button",{name:day,exact:true}).evaluate(el=>document.activeElement===el));
    await page.keyboard.press("Escape");
  }
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
  await trigger.click();
  await page.getByRole("button",{name:"下个月"}).click();
  await page.getByRole("button",{name:"2027-01-05",exact:true}).click();
  await settled(page);
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks[0].dueDate),"2027-01-05");
  const menu=page.getByRole("button",{name:"任务操作：安排周末出游"});
  await menu.click();
  panel=page.getByRole("dialog",{name:"任务选项"});await panel.waitFor();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-task-menu.png")});
  const before=await page.evaluate(()=>window.todoFixture.calls.length);
  await page.getByRole("button",{name:"删除任务…",exact:true}).click();
  await page.keyboard.press("Escape");await panel.waitFor({state:"detached"});
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),before);
  await menu.click();
  await page.getByRole("heading",{name:"待办清单"}).click();
  await panel.waitFor({state:"detached"});
  await page.getByRole("button",{name:"更多设置"}).click();await page.getByRole("button",{name:"应用设置"}).click();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-settings.png")});
  await page.getByRole("heading",{name:"主题",exact:true}).scrollIntoViewIfNeeded();
  await page.getByRole("button",{name:"深色",exact:true}).click();
  await page.getByRole("button",{name:"保存窗口设置"}).click();await settled(page);
  assert.equal(await page.locator(".todo").getAttribute("data-theme"),"dark");
  await page.emulateMedia({colorScheme:"light"});
  assert.equal(await page.locator(".todo").getAttribute("data-theme"),"dark");
  await page.getByRole("button",{name:"更多设置"}).click();await page.getByRole("button",{name:"应用设置"}).click();
  await page.getByRole("button",{name:"跟随系统",exact:true}).click();
  await page.getByRole("button",{name:"保存窗口设置"}).click();await settled(page);
  const light=await page.locator(".todo").evaluate(node=>getComputedStyle(node).backgroundColor);
  await page.emulateMedia({colorScheme:"dark"});
  const dark=await page.locator(".todo").evaluate(node=>getComputedStyle(node).backgroundColor);
  assert.notEqual(light,dark);
  await page.getByRole("button",{name:"切换到悬浮窗"}).click();
  await page.getByRole("button",{name:"切换到单项贴条",exact:true}).click();
  await page.setViewportSize({width:320,height:148});
  assert.equal(await page.locator(".compact-title").count(),1);
  const toggle=page.getByRole("button",{name:"已完成 1",exact:true});
  const header = page.locator(".compact-header");
  const beforeExpansion = await header.boundingBox();
  const undo = page.getByRole("button",{name:"撤销",exact:true});
  const update = page.locator(".banner.update");
  await undo.waitFor();
  await page.evaluate(() => Object.assign(window.todoFixture.updateStatus, {
    enabled:true, phase:"available", offer:{version:"0.8.1"}
  }));
  await update.waitFor({state:"attached"});
  assert.ok(await update.isHidden(), "有撤销提示时暂缓显示更新横幅");
  assert.ok(await undo.evaluate(node => {
    const {x, y, width, height} = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width/2, y + height/2));
  }), "撤销入口不应被更新提示挤出窗口");
  await assertCompletedToggleReachable(toggle);
  await toggle.click();
  await page.getByRole("checkbox",{name:"恢复：整理旅行照片"}).waitFor();
  assert.ok(await page.getByRole("checkbox",{name:"恢复：整理旅行照片"}).evaluate(node=>{
    const row=node.getBoundingClientRect(), area=node.closest(".compact-scroll").getBoundingClientRect();
    return row.top>=area.top && row.bottom<=area.bottom;
  }),"the first completed item is visible immediately after expanding");
  assert.deepEqual(await header.boundingBox(),beforeExpansion,"展开已完成不应卷走顶部操作栏");
  await page.getByRole("checkbox",{name:"恢复：整理旅行照片"}).scrollIntoViewIfNeeded();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-edge-completed.png")});
  await page.getByRole("checkbox",{name:"恢复：整理旅行照片"}).click();
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.find(t=>t.id==="c").completed),false);
  await page.locator(".completed-toggle").waitFor({state:"detached"});
  await update.waitFor({state:"visible"});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  await page.close();
  console.log("PASS: date calendar fixed layer/no row expansion/month nav, Escape/focus/outside; delete confirmation; explicit and live system theme; true 320x148 edge completed disclosure/restore.");
}

async function testDeadlines() {
  const page = await browser.newPage({viewport:{width:320,height:460},colorScheme:"dark",timezoneId:"Asia/Shanghai",reducedMotion:"reduce"});
  const button = name => page.getByRole("button",{name,exact:true});
  const date = page.getByLabel("指定日期",{exact:true});
  const time = page.getByLabel("截止时间",{exact:true});
  const title = "提交周报";
  const deadline = page.getByRole("button",{name:/^调整日期 提交周报：/});
  const calls = () => page.evaluate(()=>window.todoFixture.calls.length);
  const saved = () => page.evaluate(()=>window.todoFixture.tasks.find(t=>t.title==="提交周报"));
  const capture = async name => {
    if (process.env.TODO_SCREENSHOT) await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png",`-deadline-${name}.png`)});
  };
  await page.addInitScript(installDesktopFixture,[
    {id:"all-day",title:"整理资料",dueDate:"2026-12-23",completed:false,createdOrder:1},
    {id:"later",title:"产品评审",dueDate:"2026-12-23",dueTime:"14:30",completed:false,createdOrder:2}
  ]);
  await page.clock.setFixedTime(new Date("2026-12-23T01:59:00Z"));
  await page.goto(base);
  await settled(page);
  await button("新任务日期：今天").click();
  const calendar=page.getByRole("dialog",{name:"选择日期"});
  const anchor=await page.locator(".new-task .date-button").boundingBox();
  for (const rows of [5,6]) {
    if (rows===6) await button("下个月").click();
    const bounds=await calendar.boundingBox();
    assert.ok(bounds.y>=anchor.y+anchor.height && bounds.y+bounds.height<=460,
      "the calendar must leave its trigger visible, including six-week months");
    const expectedRight = Math.max(8 + bounds.width, Math.min(anchor.x + anchor.width, page.viewportSize().width - 8));
    assert.ok(Math.abs(bounds.x + bounds.width - expectedRight) <= 1, "日历右缘应对齐触发按钮并保留屏幕边距");
    assert.equal(await calendar.getAttribute("data-arrow"),"top");
    assert.ok(await calendar.locator(".popover-body").evaluate(el=>
      el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth));
  }
  await button("上个月").click();
  await button("添加时间").click();
  const fieldSize = field => field.evaluate(input => {
    const { x, width, height } = input.getBoundingClientRect();
    return { x, width, height };
  });
  assert.deepEqual(await fieldSize(date), await fieldSize(time), "指定日期与截止时间应等宽、等高且左对齐");
  assert.ok((await button("确定").boundingBox()).x < (await button("取消").boundingBox()).x);
  assert.ok(await button("确定").isDisabled());
  assert.equal(await time.inputValue(),"");
  assert.equal(await time.getAttribute("placeholder"),"时:分");
  const confirmBounds=await button("确定").boundingBox();
  await time.pressSequentially("1230");
  assert.equal(await time.inputValue(),"12:30");
  assert.ok(await button("确定").isEnabled());
  assert.deepEqual(await button("确定").boundingBox(),confirmBounds);
  await time.press("Enter");
  await button("新任务日期：今天 12:30").click();
  await button("调整时间 12:30").click();
  assert.equal(await time.inputValue(),"12:30");
  await time.evaluate(input=>input.setSelectionRange(2,3));
  await time.press("Delete");
  assert.equal(await time.inputValue(),"1230","deleting the colon must not immediately put it back");
  assert.ok(await button("确定").isDisabled());
  for (const invalid of ["12:", "24:00", "12:60", "12:30:05", "12345", ""]) {
    await time.fill(invalid);
    assert.ok(await button("确定").isDisabled(),invalid);
    await time.press("Enter");
    assert.ok(await time.isVisible());
    assert.equal(await calls(),0);
  }
  await time.fill("9：05");
  assert.equal(await time.inputValue(),"09:05");
  await time.fill("2359");
  assert.equal(await time.inputValue(),"23:59");
  assert.ok(await button("确定").isEnabled());
  await time.fill("10:00");
  await capture("edit");
  await button("确定").click();
  assert.equal(await calls(),0);
  await add(page,title);
  assert.equal((await saved()).dueTime,"10:00");
  await button("新任务日期：今天").waitFor();
  assert.deepEqual(await page.locator(".task-title").allInnerTexts(),[title,"产品评审","整理资料"]);
  await capture("before");
  await page.clock.setFixedTime(new Date("2026-12-23T02:00:00Z"));
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  assert.equal(await deadline.innerText(),"今天 10:00");
  await page.clock.setFixedTime(new Date("2026-12-23T02:01:00Z"));
  await button("调整日期 提交周报：逾期 10:00").waitFor();
  assert.equal(await page.locator(".date-button.overdue").count(),1);
  assert.equal(await calls(),1,"minute changes are display-only");
  await capture("overdue");
  await deadline.click();
  await button("调整时间 10:00").click();
  await time.pressSequentially("2400");
  assert.equal(await time.inputValue(),"24:00");
  assert.equal(await time.getAttribute("aria-invalid"),"true");
  await time.press("Enter");
  assert.equal(await calls(),1);
  assert.equal((await saved()).dueTime,"10:00");
  await time.fill("12:00");
  assert.ok(await button("确定").isEnabled());
  await button("取消").click();
  assert.equal(await calls(),1);
  await button("今天 3").click();
  await deadline.click();
  await button("调整时间 10:00").click();
  await time.fill("15:00");
  await page.evaluate(()=>{
    const f=window.todoFixture;
    f.tasks.at(-1).dueTime="10:30";
    f.quickRevision++;
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("dialog").getByRole("alert").filter({hasText:"其他窗口"}).waitFor();
  await button("关闭").click();
  assert.equal(await calls(),1);
  assert.equal(await deadline.innerText(),"今天 10:30");
  await deadline.click();
  await button("明天").click();
  await button("今天 2").waitFor();
  assert.equal((await saved()).dueTime,"10:30");
  // The second window saves after the previous poll but before undo.
  await page.evaluate(()=>{window.todoFixture.tasks.at(-1).dueTime="13:30";});
  await button("撤销").click();
  await page.getByRole("alert").filter({hasText:"其他窗口"}).waitFor();
  assert.equal(await button("重试保存").count(),0);
  assert.equal(await button("撤销").count(),0);
  assert.equal((await saved()).dueTime,"13:30");
  await button("关闭").click();
  await button("全部 3").click();
  await deadline.click();
  await button("今天").click();
  await button("今天 3").click();
  await deadline.click();
  await button("明天").click();
  await button("今天 2").waitFor();
  await button("撤销").click();
  await button("今天 3").waitFor();
  assert.equal(await deadline.innerText(),"今天 13:30");
  await button("全部 3").click();
  const askDelete = async () => {
    await button("任务操作：提交周报").click();
    await button("删除任务…").click();
    await button("确认删除").waitFor();
  };
  await askDelete();
  // A quick edit can commit between opening the confirmation and the next poll.
  await page.evaluate(() => {
    const f = window.todoFixture;
    f.tasks.at(-1).dueTime = "13:45";
    f.quickRevision++;
    document.querySelector(".danger-button").click();
  });
  await page.getByRole("alert").filter({hasText:"重新确认删除"}).waitFor();
  assert.equal(await button("重试保存").count(),0);
  assert.equal(await button("撤销").count(),0);
  assert.equal(await deadline.innerText(),"今天 13:45");
  await button("关闭").click();
  await askDelete();
  await page.evaluate(()=>window.todoFixture.failAfterCommit=true);
  await button("确认删除").click();
  await button("重试保存").click();
  await button("撤销").click();
  await button("全部 3").waitFor();
  assert.equal((await saved()).dueTime,"13:45");
  await deadline.click();
  await button("调整时间 13:45").click();
  await page.getByLabel("设置截止时间").uncheck();
  await button("确定").click();
  assert.equal((await saved()).dueTime,null);
  await deadline.click();
  await button("添加时间").click();
  await date.fill("2026-12-23");
  await time.fill("00:00");
  await page.evaluate(()=>window.todoFixture.failAfterCommit=true);
  await button("确定").click();
  await button("重试保存").click();
  await settled(page);
  const [first,replayed] = await page.evaluate(()=>window.todoFixture.calls.slice(-2));
  assert.deepEqual(first,replayed);
  assert.equal(first.operation.dueTime,"00:00");
  await button("切换到悬浮窗").click();
  await page.setViewportSize({width:320,height:240});
  await button("调整日期 提交周报：逾期 00:00").waitFor();
  await deadline.click();
  await button("调整时间 00:00").click();
  await time.fill("09:00");
  await button("确定").click();
  await button("切换到单项贴条").click();
  await page.setViewportSize({width:320,height:148});
  await page.getByText("逾期 09:00",{exact:true}).waitFor();
  await capture("edge");
  const sort = page.getByRole("button", {name:/^切换悬浮排序：/});
  await sort.click();
  const menu = page.getByRole("dialog", {name:"切换悬浮排序"});
  for (const label of ["最重要", "接下来", "今日重点", "最近截止", "今日未完成"]) {
    if (await button(label).getAttribute("aria-pressed") !== "true") {
      await button(label).click();
      await button("切换悬浮排序：" + label).click();
    }
    const selected = menu.getByRole("button", {name:label, pressed:true});
    await selected.waitFor();
    const layout = await selected.evaluate(item => {
      const panel = item.closest('[role="dialog"]');
      const body = panel.firstElementChild;
      const range = document.createRange();
      range.selectNodeContents(item.firstChild);
      const text = range.getBoundingClientRect();
      const check = item.querySelector("svg").getBoundingClientRect();
      const button = item.getBoundingClientRect();
      return {
        centerX:panel.offsetLeft + panel.offsetWidth / 2,
        centerY:panel.offsetTop + panel.offsetHeight / 2,
        fits:body.scrollWidth <= body.clientWidth && body.scrollHeight <= body.clientHeight,
        left:text.left - button.left, right:button.right - check.right, gap:check.left - text.right,
      };
    });
    assert.deepEqual([layout.centerX,layout.centerY,layout.fits], [160,74,true], label);
    assert.ok(Math.abs(layout.left-layout.right) < 1 && layout.left >= 7 && layout.gap <= 6, JSON.stringify(layout));
  }
  await page.keyboard.press("Escape");
  assert.ok(await sort.evaluate(item => document.activeElement === item));
  await button("悬浮窗选项").click();
  await button("恢复完整清单").click();
  await page.setViewportSize({width:320,height:460});
  await deadline.click();
  await button("清除日期").click();
  assert.equal((await saved()).dueTime,null);
  assert.equal((await saved()).dueDate,null);
  await page.close();
  console.log("PASS: local deadline order and minute cutoff, create, edit, cancel, postpone, undo, clear, retry, compact and edge.");
}

async function testShortcutRecorder() {
  for (const modifier of ["Ctrl + Shift", "⌘ + Shift"]) {
    const page = await browser.newPage({viewport:{width:320,height:460},colorScheme:modifier.startsWith("Ctrl")?"dark":"light"});
    await page.addInitScript(installDesktopFixture, []);
    await page.goto(base);
    await settled(page);
    await page.evaluate(value => { window.todoFixture.shortcut.modifier = value; }, modifier);
    const button = name => page.getByRole("button", {name, exact:true});
    const recorder = button("录制快捷键");
    const chord = modifier.startsWith("Ctrl") ? "Control+Shift+" : "Meta+Shift+";
    await button("更多设置").click();
    await button("应用设置").click();
    await page.getByLabel("启用全局快捷输入").check();
    await recorder.click();
    await recorder.press(chord+"q");
    await page.getByRole("alert").filter({hasText:"Q 除外"}).waitFor();
    await recorder.press("Escape");
    assert.equal(await recorder.getAttribute("aria-pressed"),"false");
    await recorder.click();
    await recorder.press(chord+"k");
    assert.deepEqual(await recorder.locator("kbd").allTextContents(),modifier.startsWith("Ctrl")?["Ctrl","Shift","K"]:["⌘","⇧","K"]);
    assert.ok(await page.locator('button[aria-label="保存窗口设置"]').isDisabled());
    assert.ok(await button("保存窗口设置").isHidden());
    await button("保存快捷键设置").waitFor();
    await button("关闭").click();
    await button("继续编辑").click();
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.shortcutSaves),[]);
    await button("保存快捷键设置").click();
    await page.getByText("已登记 "+modifier+" + K").waitFor();
    await page.evaluate(()=>{window.todoFixture.occupiedKey="F7";});
    await recorder.click();
    await recorder.press(chord+"F7");
    await button("保存快捷键设置").click();
    await page.getByRole("alert").filter({hasText:"原设置保留"}).waitFor();
    assert.equal(await page.evaluate(()=>window.todoFixture.shortcut.config.key),"K");
    await button("恢复默认").click();
    assert.equal(await recorder.locator("kbd").last().innerText(),"Space");
    await button("还原已保存").click();
    assert.equal(await recorder.locator("kbd").last().innerText(),"K");
    assert.equal(await page.getByRole("alert").count(),0);
    assert.equal(await page.evaluate(()=>window.todoFixture.shortcutSaves.length),2);
    await button("关闭").click();
    await page.evaluate(()=>{window.todoFixture.shortcut={...window.todoFixture.shortcut,supported:false,active:false,warning:null};});
    await button("更多设置").click();
    await button("应用设置").click();
    await page.getByText("此环境暂不支持全局快捷键。").waitFor();
    assert.equal(await recorder.count(),0);
    await page.close();
  }
  console.log("PASS: shortcut recorder on both modifier schemes, cancel, explicit save, conflict, reset and unsupported state.");
}

async function testSettingsRecovery() {
  const page = await browser.newPage({viewport:{width:320,height:460},colorScheme:"dark"});
  const button = name => page.getByRole("button", {name,exact:true});
  await page.addInitScript(installDesktopFixture, []);
  await page.goto(base);
  await settled(page);
  await button("更多设置").click();
  await button("备份与恢复").click();
  await button("导出备份").waitFor();
  assert.ok(await button("导出备份").evaluate(el=>document.activeElement===el));
  await button("本机快照").click();
  await page.getByText("还没有快照。").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await button("本机快照").evaluate(el=>document.activeElement===el));
  await page.evaluate(()=>{
    const f=window.todoFixture;
    f.snapshots=[{id:42,day:"2026-12-22",kind:"daily"}];
    f.nextBackup={version:2,tasks:[{id:"a",title:"快照任务",dueDate:null,completed:false,createdOrder:1,priority:"normal"}]};
  });
  await button("本机快照").click();
  await button("查看并恢复").click();
  await page.getByText("恢复 1 条任务？").waitFor();
  await button("取消").click();
  assert.ok(await button("本机快照").evaluate(el=>document.activeElement===el));
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
  await button("AI 助手").click();
  const model=page.getByLabel("模型名称");
  await model.fill("draft-model");
  await page.evaluate(()=>{window.todoFixture.aiOffline=true;});
  await button("保存 AI 设置").click();
  await button("重新读取 AI 设置").waitFor();
  await button("关闭").click();
  await button("继续编辑").click();
  await page.evaluate(()=>{window.todoFixture.aiOffline=false;});
  await button("重新读取 AI 设置").click();
  assert.equal(await model.inputValue(),"draft-model");
  await page.getByLabel("启用此服务商").check();
  await button("保存 AI 设置").click();
  await page.getByLabel("新 API Key").fill("synthetic-key");
  for (const action of ["保存 AI 设置","删除此密钥"]) {
    await page.evaluate(()=>{window.todoFixture.credentialUnknown=true;});
    await button(action).click();
    await page.getByText("密钥状态未知",{exact:true}).waitFor();
    assert.equal(await page.getByText(/已保存至系统凭据库|已保存凭据已移除/).count(),0);
    assert.equal(await page.getByLabel("新 API Key").inputValue(),"");
    await page.evaluate(()=>{window.todoFixture.credentialUnknown=false;});
    await button("重新读取 AI 设置").click();
  }
  await button("关闭").click();
  await button("更多设置").click();
  await button("AI 助手").click();
  await page.getByText("尚未保存 API Key").waitFor();
  await button("打开设置").click();
  await page.getByLabel("新 API Key").fill("synthetic-key");
  await button("关闭").click();
  await button("放弃并关闭").click();
  assert.equal(await page.evaluate(()=>window.todoFixture.credential),false);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.aiCalls),[]);
  await page.close();
  console.log("PASS: snapshot preview, cancel and return focus, retained provider draft, unknown credentials and discard without sending.");
}

async function testKeyBeforeModel() {
  const page=await browser.newPage({viewport:{width:360,height:460},colorScheme:"dark"});
  await page.addInitScript(installDesktopFixture,[]);
  await page.goto(base);
  await settled(page);
  const button=name=>page.getByRole("button",{name,exact:true});
  for(const name of ["更多设置","应用设置","AI 助手"]) await button(name).click();
  const model=page.getByLabel("模型名称");
  const key=page.getByLabel("新 API Key");
  assert.equal(await model.inputValue(),"");
  await key.fill("synthetic-key");
  await button("保存 AI 设置").click();
  await page.getByText("API Key · 已保存").waitFor();
  assert.equal(await key.inputValue(),"");
  assert.ok(await model.evaluate(el=>document.activeElement===el));
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-key-first.png")});
  await page.keyboard.type("fixture-model");
  await page.getByLabel("启用此服务商").check();
  await button("保存 AI 设置").click();
  await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
  assert.equal(await model.inputValue(),"fixture-model");
  assert.equal(await page.evaluate(()=>window.todoFixture.credential),true);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.aiCalls),[]);
  await page.close();
  console.log("PASS: save key first, focus model and enable provider without sending.");
}

async function testCombinedAiSettings() {
  const page=await browser.newPage({viewport:{width:320,height:460},colorScheme:"light"});
  await page.addInitScript(installDesktopFixture,[]);
  await page.goto(base);
  await settled(page);
  const button=name=>page.getByRole("button",{name,exact:true});
  for(const name of ["更多设置","应用设置","AI 助手"]) await button(name).click();
  const model=page.getByLabel("模型名称");
  const address=page.getByLabel("API 基础地址");
  const key=page.getByLabel("新 API Key");
  const provider = combo(page, "当前服务商");
  async function assertProviderCount(expected) {
    const list = await openCombo(provider);
    assert.equal(await list.getByRole("option").count(), expected);
    await page.keyboard.press("Escape");
    await assertComboClosed(provider);
  }
  await page.getByRole("radio",{name:"OpenAI 兼容"}).check();
  await address.fill("https://example.invalid/v1");
  await model.fill("fixture");
  assert.ok(await key.isEditable());
  await key.fill("temporary-key");
  await page.evaluate(()=>{window.todoFixture.aiOffline=true;});
  await button("保存 AI 设置").click();
  await button("重新读取 AI 设置").waitFor();
  await page.evaluate(()=>{window.todoFixture.aiOffline=false;});
  await button("重新读取 AI 设置").click();
  assert.equal(await model.inputValue(),"fixture");
  assert.equal(await key.inputValue(),"");
  assert.equal(await page.evaluate(()=>window.todoFixture.credential),false);
  await key.fill("synthetic-key");
  await model.fill("fixture-edited");
  await address.fill("https://example.invalid/v2");
  await page.getByLabel("启用此服务商").check();
  assert.equal(await key.inputValue(),"synthetic-key");
  assert.equal(await page.evaluate(()=>window.todoFixture.aiConfig.revision),0);
  await key.focus();
  await key.evaluate(el=>el.scrollIntoView({block:"nearest"}));
  assert.ok(await key.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return document.elementFromPoint(box.x+5,box.bottom-2)===el;
  }));
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-combined.png")});
  await button("保存 AI 设置").click();
  await page.getByText("API Key · 已保存").waitFor();
  assert.equal(await key.inputValue(),"");
  const saved=await page.evaluate(()=>window.todoFixture.aiConfig);
  assert.equal(saved.model,"fixture-edited");
  assert.equal(saved.baseUrl,"https://example.invalid/v2");
  assert.ok(saved.enabled);
  assert.equal(JSON.stringify(saved).includes("synthetic-key"),false);

  await address.fill("https://another.invalid/v1");
  await key.fill("second-key");
  await button("另存为新服务商").click();
  await page.getByText("API Key · 已保存").waitFor();
  assert.notEqual(await provider.getAttribute("value"),"legacy");
  assert.equal(await page.getByLabel("启用此服务商").isChecked(),false);
  await choose(provider, "legacy");
  await page.getByText("已切换服务商，不会自动发送请求。").waitFor();
  assert.equal(await address.inputValue(),saved.baseUrl);
  assert.ok(await button("删除此密钥").isEnabled());

  await button("新增服务商").click();
  await address.fill("https://first.invalid/v1");
  await key.fill("first-draft");
  await address.fill("https://second.invalid/v1");
  assert.equal(await key.inputValue(),"");
  await page.getByText("已切换接口，请重新填写密钥。").waitFor();
  await key.fill("second-draft");
  await address.fill("");
  assert.equal(await key.inputValue(),"");
  await key.fill("draft-key");
  await choosePreset(combo(page, "快速选用接口"), "硅基流动");
  assert.equal(await key.inputValue(),"");
  await key.fill("test-key");
  await model.fill("new-model");
  await page.evaluate(()=>{window.todoFixture.failKeySave=true;});
  await button("保存新服务商（默认关闭）").click();
  await page.getByText(/设置已保存.*密钥.*系统凭据库保存失败/).waitFor();
  assert.equal(await model.inputValue(),"new-model");
  assert.equal(await key.inputValue(),"");
  await assertProviderCount(3);
  await page.evaluate(()=>{window.todoFixture.failKeySave=false;});
  await key.fill("test-key");
  await button("保存 AI 设置").click();
  await page.getByText("API Key · 已保存").waitFor();
  await assertProviderCount(3);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.aiCalls),[]);
  await page.close();
  console.log("PASS: edit settings and key together, preserve previous target and recover a partial save.");
}

async function testProviderDrafts() {
  const page=await browser.newPage({viewport:{width:320,height:460},colorScheme:"dark"});
  await page.addInitScript(installDesktopFixture,[]);
  await page.goto(base);
  await settled(page);
  const button=name=>page.getByRole("button",{name,exact:true});
  for(const name of ["更多设置","应用设置","AI 助手"]) await button(name).click();
  const compatible=page.getByRole("radio",{name:"OpenAI 兼容"});
  const deepseek=page.getByRole("radio",{name:"DeepSeek 官方"});
  const address=page.getByLabel("API 基础地址");
  const model=page.getByLabel("模型名称");
  const name=page.getByLabel("服务商名称");
  const prompt=page.getByLabel("AI 识别规则");
  const enabled=page.getByLabel("启用此服务商");
  await model.fill("deepseek-test");
  await prompt.fill("仅用于第一套");
  assert.equal(await page.getByLabel("提示词场景").count(),0);
  await page.getByText(/每次识别都会附带这些规则/).waitFor();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-prompt.png")});
  await enabled.check();
  await compatible.check();
  assert.equal(await address.inputValue(),"https://api.openai.com/v1");
  assert.equal(await name.inputValue(),"OpenAI");
  const provider = combo(page, "当前服务商");
  assert.equal(await provider.locator(".select-title").innerText(),"DeepSeek");
  assert.ok(await provider.isDisabled());
  await page.getByText("保存后将「DeepSeek」改名为「OpenAI」").waitFor();
  await page.locator(".panel-scroll").evaluate(el=>el.scrollTop=0);
  const box = await provider.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await assertComboClosed(provider);
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-provider-draft.png")});
  assert.equal(await model.inputValue(),"");
  assert.equal(await prompt.inputValue(),"");
  assert.equal(await enabled.isChecked(),false);
  await address.fill("https://example.invalid/v1");
  await name.fill("自定义");
  await model.fill("custom-test");
  await deepseek.check();
  assert.equal(await address.inputValue(),"https://api.deepseek.com");
  assert.equal(await name.inputValue(),"DeepSeek");
  assert.equal(await model.inputValue(),"deepseek-test");
  assert.equal(await prompt.inputValue(),"仅用于第一套");
  assert.equal(await enabled.isChecked(),true);
  await compatible.check();
  assert.equal(await address.inputValue(),"https://example.invalid/v1");
  assert.equal(await name.inputValue(),"自定义");
  assert.equal(await model.inputValue(),"custom-test");
  await button("取消未保存修改").click();
  assert.ok(await provider.isEnabled());
  assert.equal(await deepseek.isChecked(),true);
  assert.equal(await model.inputValue(),"");
  await compatible.check();
  assert.equal(await address.inputValue(),"https://api.openai.com/v1");
  await button("取消未保存修改").click();
  assert.equal(await page.evaluate(()=>window.todoFixture.aiConfig.revision),0);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.aiCalls),[]);
  await page.close();
  console.log("PASS: protocol defaults, independent drafts, cancel and no implicit save or AI request.");
}

async function testSmartRecognition() {
  const page=await browser.newPage({viewport:{width:360,height:460},colorScheme:"dark",timezoneId:"Asia/Shanghai"});
  page.setDefaultTimeout(4000);
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.addInitScript(installDesktopFixture,["上线","另一个项目"].map((title,i)=>({id:String(i),title,dueDate:null,completed:false,createdOrder:i+1})));
  await page.goto(base);
  await settled(page);
  const button=name=>page.getByRole("button",{name,exact:true});
  const draft=page.getByRole("textbox",{name:"添加待办",exact:true});
  const input=page.getByLabel("待办内容和要求");
  await page.evaluate(()=>{
    const f=window.todoFixture;
    f.credential=true;
    Object.assign(f.aiConfig,{enabled:true,model:"fixture"});
    Object.assign(f.aiConfig.prompts,{smart:"保留项目名",plan:"计划专用"});
    f.smartProposal={summary:"核对新增和拆分",date:null,dueTime:null,actions:[
      {type:"create",id:"new",title:"测试 BMS",dueDate:"2026-12-23",dueTime:"10:00",priority:"normal"},
      {type:"split",id:"0",subtasks:[{id:"step",title:"检查发布版本",dueDate:null,dueTime:null,priority:"normal"}]}
    ]};
  });
  const text="明天 10 点测试 BMS，并拆分上线任务";
  await draft.fill(text);
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-entry.png")});
  await button("AI 识别").click();
  assert.equal(await input.inputValue(),text);
  assert.ok(await input.evaluate(el=>el===document.activeElement));
  assert.equal(await page.getByRole("textbox").count(),1);
  assert.equal(await page.getByRole("button",{name:/综合识别|今日计划|识别日期|拆分任务|优先级建议/}).count(),0);
  assert.equal(await page.getByRole("checkbox").count(),0);
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-unified.png")});
  await button("关闭").click();
  assert.equal(await draft.inputValue(),text);
  await page.setViewportSize({width:320,height:460});
  await page.evaluate(()=>{window.todoFixture.material="mica"; window.dispatchEvent(new Event("focus"));});
  await page.locator(".todo[data-platform=windows]").waitFor();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-entry-win.png")});
  await button("AI 识别").click();
  await page.getByText("关联已有待办").click();
  await page.getByRole("checkbox",{name:"上线"}).check();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-smart.png")});
  await button("预览发送内容").click();
  await page.getByText(/自定义提示词.*保留项目名/).waitFor();
  assert.equal(await page.getByText(/计划专用/).count(),0);
  assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);
  await button("确认发送（可能收费）").click();
  await button("确认写入 2 项").waitFor();
  const request=await page.evaluate(()=>window.todoFixture.aiCalls[0].request);
  assert.equal(request.scenario,"smart");
  assert.equal(request.instruction,text);
  assert.deepEqual(request.tasks.map(t=>t.id),["0"]);
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
  assert.equal(await page.getByLabel("标题",{exact:true}).inputValue(),"测试 BMS");
  assert.equal(await page.getByLabel("截止时间",{exact:true}).first().inputValue(),"10:00");
  await page.getByLabel("步骤 1").fill("核对版本");
  await button("确认写入 2 项").click();
  await page.getByText("已确认写入 AI 建议 · 到期提醒已关闭",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.tasks.map(t=>t.title)),["上线","另一个项目","测试 BMS","核对版本"]);
  assert.equal(await draft.inputValue(),"");
  for(const label of ["更多设置","应用设置","AI 助手"])await button(label).click();
  assert.equal(await page.getByLabel("AI 识别规则").inputValue(),"保留项目名");
  await page.getByText("查看旧版提示词（不会发送）").click();
  await page.getByText(/计划专用/).waitFor();
  await page.close();
  console.log("PASS: smart recognition, draft handoff, scoped preview, combined create and split.");
}

async function testSettingsAndAi() {
  const page=await browser.newPage({viewport:{width:360,height:460},timezoneId:"Asia/Shanghai"});
  await page.addInitScript(installDesktopFixture,{tasks:[
    {id:"low",title:"普通事项",dueDate:"2026-12-21",completed:false,createdOrder:1,priority:"low"},
    {id:"high",title:"重要事项",dueDate:"2026-12-24",dueTime:"10:00",completed:false,createdOrder:2,priority:"high"},
    {id:"next",title:"最近事项",dueDate:"2026-12-22",completed:false,createdOrder:3,priority:"normal"}
  ],material:"liquidGlass"});
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.goto(base);await settled(page);
  await page.getByRole("button",{name:"更多设置"}).click();
  await page.getByRole("button",{name:"应用设置"}).click();
  await page.getByRole("button",{name:"悬浮窗 精简置顶"}).click();
  await page.getByRole("button",{name:"2 项",exact:true}).click();
  await page.getByRole("button",{name:"保存并切换到悬浮窗"}).click();
  await page.getByText("专注待办").waitFor({state:"attached"});
  assert.deepEqual(await page.locator(".compact-title").allTextContents(),["重要事项","最近事项"]);
  assert.deepEqual(await page.locator(".focus-row .date-button").allInnerTexts(),["12月24日 10:00","今天"]);
  assert.match(await page.getByRole("button",{name:"任务操作：重要事项"}).getAttribute("title"),/高优先级/);
  await page.setViewportSize({width:320,height:240});
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-compact.png")});
  const more=page.getByRole("button",{name:"悬浮窗选项",exact:true});
  assert.equal(await page.locator(".compact-header .controls button").count(),2);
  const bounds=await more.boundingBox();
  assert.deepEqual([320-bounds.x-bounds.width/2,bounds.y+bounds.height/2],[26,16]);
  await more.click();
  await page.keyboard.press("Escape");
  assert.ok(await more.evaluate(b=>document.activeElement===b));
  await more.click();
  await page.getByRole("button",{name:"贴到最近的边"}).click();
  assert.equal(await page.evaluate(()=>window.todoFixture.snapCount),1);
  await page.getByRole("button",{name:"切换悬浮排序：最重要"}).click();
  await page.getByRole("button",{name:"今日未完成",exact:true}).click();
  await page.getByRole("button",{name:"切换悬浮排序：今日未完成"}).waitFor();
  assert.match(await page.locator(".compact-header").innerText(),/今日未完成/);
  assert.deepEqual(await page.locator(".compact-title").allTextContents(),["普通事项","最近事项"]);
  await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
  await page.getByRole("button",{name:"悬浮窗设置"}).click();
  await page.setViewportSize({width:360,height:460});
  await page.getByRole("group",{name:"悬浮窗显示"}).getByRole("button",{name:"最近截止"}).click();
  await page.getByRole("button",{name:"保存窗口设置"}).click();
  await page.getByText("专注待办").waitFor({state:"attached"});
  assert.match(await page.locator(".compact-title").first().innerText(),/普通事项/);
  await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
  await page.getByRole("button",{name:"悬浮窗设置"}).click();
  await page.getByRole("button",{name:"完整清单 全部待办"}).click();
  await page.getByRole("button",{name:"保存并切换到完整清单"}).click();
  await settled(page);
  await page.getByRole("button",{name:"更多设置"}).click();
  await page.getByRole("button",{name:"应用设置"}).click();
  await page.getByRole("button",{name:"AI 助手",exact:true}).click();
  await page.getByLabel("启用此服务商").check();
  await page.getByLabel("模型名称").fill("fixture-model");
  await page.getByLabel("AI 识别规则").fill("第一套提示");
  await page.getByRole("button",{name:"保存 AI 设置"}).click();
  await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
  await page.getByLabel("新 API Key").fill("test-placeholder-not-secret");
  await page.getByRole("button",{name:"保存 AI 设置"}).click();
  await page.getByText("已保存至系统凭据库。").waitFor();
  assert.equal(await page.getByLabel("新 API Key").inputValue(),"");
  const compatible=page.getByRole("radio",{name:"OpenAI 兼容"});
  const deepseek=page.getByRole("radio",{name:"DeepSeek 官方"});
  await compatible.check();
  await page.getByText("API Key · 未保存").waitFor();
  assert.equal(await page.getByLabel("新 API Key").isEditable(),true);
  await page.getByLabel("模型名称").fill("fixture-compatible");
  await page.getByRole("button",{name:"另存为新服务商"}).click();
  await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
  assert.deepEqual(await page.evaluate(()=>[window.todoFixture.aiConfig.provider,window.todoFixture.credential]),["compatible",false]);
  const newKey=page.getByLabel("新 API Key");
  await newKey.fill("invalid key");
  await page.getByRole("button",{name:"保存 AI 设置"}).click();
  await page.getByText("API Key 格式无效").waitFor();
  await newKey.scrollIntoViewIfNeeded();
  assert.ok(await newKey.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return document.elementFromPoint(box.left+5,box.bottom-2)===el && box.bottom<=document.querySelector('#ai-actions').getBoundingClientRect().top;
  }));
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-key-error.png")});
  await newKey.fill("fixture-compatible-key");
  await page.getByRole("button",{name:"保存 AI 设置"}).click();
  await page.getByText("API Key · 已保存").waitFor();
  const provider = combo(page, "当前服务商");
  await choose(provider, "legacy");
  await page.getByText("已切换服务商，不会自动发送请求。").waitFor();
  assert.deepEqual(await page.evaluate(()=>[window.todoFixture.aiConfig.provider,window.todoFixture.credential]),["deepseek",true]);
  await page.getByRole("button",{name:"新增服务商"}).click();
  const preset = combo(page, "快速选用接口");
  const presetTitle = preset.locator(".select-title");
  await choosePreset(preset, "硅基流动");
  await page.getByLabel("模型名称").fill("fixture-second-model");
  await page.getByLabel("AI 识别规则").fill("第二套提示");
  await deepseek.check();
  assert.equal(await presetTitle.innerText(),"DeepSeek");
  assert.equal(await page.getByLabel("模型名称").inputValue(),"");
  await compatible.check();
  assert.equal(await presetTitle.innerText(),"硅基流动");
  await choosePreset(preset, "OpenAI");
  assert.equal(await page.getByLabel("模型名称").inputValue(),"");
  await page.getByLabel("API 基础地址").fill("https://custom.invalid/api");
  assert.equal(await presetTitle.innerText(),"自定义兼容接口");
  await choosePreset(preset, "硅基流动");
  await choosePreset(preset, "自定义兼容接口");
  assert.equal(await page.getByLabel("API 基础地址").inputValue(),"https://custom.invalid/api");
  await choosePreset(preset, "硅基流动");
  assert.equal(await page.getByLabel("模型名称").inputValue(),"fixture-second-model");
  await page.getByRole("button",{name:"保存新服务商（默认关闭）"}).click();
  await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
  assert.equal(await page.getByLabel("API 基础地址").inputValue(),"https://api.siliconflow.cn/v1");
  assert.equal(await page.getByLabel("启用此服务商").isChecked(),false);
  assert.equal(await page.getByRole("button",{name:"删除此密钥"}).isEnabled(),false);
  const second = await provider.getAttribute("value");
  assert.ok(second && second !== "legacy");
  await choose(provider, "legacy");
  await page.getByText("API Key · 已保存").waitFor();
  assert.equal(await deepseek.isChecked(),true);
  assert.equal(await page.getByLabel("API 基础地址").inputValue(),"https://api.deepseek.com");
  assert.equal(await page.getByLabel("启用此服务商").isChecked(),true);
  assert.equal(await page.getByLabel("AI 识别规则").inputValue(),"第一套提示");
  await choose(provider, second);
  await page.getByText("API Key · 未保存").waitFor();
  assert.equal(await compatible.isChecked(),true);
  assert.equal(await page.getByLabel("启用此服务商").isChecked(),false);
  assert.equal(await page.getByLabel("AI 识别规则").inputValue(),"第二套提示");
  assert.equal(await page.getByLabel("新 API Key").inputValue(),"");
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-providers.png")});
  await page.getByLabel("启用此服务商").check();
  await page.getByRole("button",{name:"保存 AI 设置"}).click();
  await page.getByText("AI 设置已保存。没有发送请求。").waitFor();
  await page.getByLabel("新 API Key").fill("synthetic-second-key");
  await page.getByRole("button",{name:"保存 AI 设置"}).click();
  await page.getByText("已保存至系统凭据库。").waitFor();
  await choose(provider, "legacy");
  await page.getByText("已切换服务商，不会自动发送请求。").waitFor();
  assert.equal(await page.getByLabel("模型名称").inputValue(),"fixture-model");
  assert.equal(await page.getByRole("button",{name:"删除此密钥"}).isEnabled(),true);
  await choose(provider, second);
  await page.getByText("已切换服务商，不会自动发送请求。").waitFor();
  assert.equal(await page.getByLabel("模型名称").inputValue(),"fixture-second-model");
  // A keychain that locks immediately before an address change must reject
  // the mutation, preserve the old endpoint, and show an unknown key state.
  await page.getByLabel("API 基础地址").fill("https://example.invalid/v1");
  await page.evaluate(()=>{window.todoFixture.credentialUnknown=true;});
  await page.getByRole("button",{name:"另存为新服务商"}).click();
  await page.getByText("API Key · 状态未知").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.aiConfig.baseUrl),"https://api.siliconflow.cn/v1");
  assert.equal(await page.getByRole("button",{name:"删除服务商",exact:true}).isEnabled(),false);
  assert.equal(await page.getByLabel("新 API Key").isEnabled(),false);
  await page.evaluate(()=>{window.todoFixture.credentialUnknown=false;});
  await page.getByRole("button",{name:"重新读取 AI 设置"}).click();
  await page.getByText("API Key · 已保存").waitFor();
  assert.equal(await page.getByLabel("API 基础地址").inputValue(),"https://api.siliconflow.cn/v1");
  // After a confirmed key deletion but failed final database write, the
  // profile survives with no usable key and the refreshed revision permits retry.
  const oldRevision=await page.evaluate(()=>window.todoFixture.aiConfig.revision);
  await page.evaluate(()=>{window.todoFixture.failDeleteProfileCommit=true;});
  await page.getByRole("button",{name:"删除服务商",exact:true}).click();
  await page.getByRole("button",{name:"确认删除服务商"}).click();
  await page.getByText(/已删除密钥，但未能删除服务商/).waitFor();
  await page.getByText("API Key · 未保存").waitFor();
  assert.equal(await provider.getAttribute("value"),second);
  assert.equal(await page.evaluate(()=>window.todoFixture.aiConfig.revision),oldRevision+1);
  await page.getByRole("button",{name:"删除服务商",exact:true}).click();
  await page.getByRole("button",{name:"确认删除服务商"}).click();
  await page.getByText("已删除此服务商及其本机凭据。").waitFor();
  assert.equal(await provider.getAttribute("value"),"legacy");
  assert.equal(await page.getByRole("button",{name:"删除此密钥"}).isEnabled(),true);
  assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);

  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("button",{name:"更多设置"}).click();
  await page.getByRole("button",{name:"AI 助手",exact:true}).click();
  await page.getByLabel("待办内容和要求").fill("按今天安排");
  await page.getByText("关联已有待办").click();
  await page.getByRole("checkbox",{name:"重要事项",exact:true}).check();
  await page.getByRole("button",{name:"预览发送内容"}).click();
  await page.getByText("https://api.deepseek.com/chat/completions",{exact:true}).waitFor();
  await page.getByText(/本地时间 2026-12-22 12:00/).waitFor();
  await page.getByText(/2026-12-24 10:00/).waitFor();
  await page.getByText("查看内置提示词").click();
  await page.getByText("仅输出待办建议。 综合识别待办。",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);
  await page.getByRole("button",{name:"返回",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls.length),0);
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
  await page.getByRole("button",{name:"预览发送内容"}).click();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-send-preview.png")});
  await page.getByRole("button",{name:"确认发送（可能收费）"}).click();
  await page.getByText("建议预览 · 尚未保存").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.aiCalls[0].request.tasks.map(t=>t.id)),["high"]);
  assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls[0].request.tasks[0].dueTime),"10:00");
  assert.equal(await page.evaluate(()=>window.todoFixture.aiCalls[0].request.localTime),"12:00");
  const time = page.getByLabel("截止时间",{exact:true});
  assert.equal(await time.inputValue(),"14:30");
  await time.fill("15:45");
  await page.getByLabel("标题",{exact:true}).fill("用户编辑后的建议");
  const priority = combo(page, "优先级");
  assert.equal(await priority.getAttribute("value"), "high");
  await choose(priority, "low");
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-ai-preview.png")});
  await page.evaluate(()=>window.todoFixture.failAfterCommit=true);
  await page.getByRole("button",{name:"确认写入 1 项"}).click();
  await page.getByRole("button",{name:"重试保存"}).waitFor();
  await page.getByRole("button",{name:"重试保存"}).click();
  await page.getByText("已确认写入 AI 建议 · 到期提醒已关闭",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.find(t=>t.id==="mock-ai-new").title),"用户编辑后的建议");
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.find(t=>t.id==="mock-ai-new").dueTime),"15:45");
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.find(t=>t.id==="mock-ai-new").priority),"low");
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.filter(t=>t.id==="mock-ai-new").length),1);
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),2);
  assert.equal(await page.evaluate(()=>window.todoFixture.calls[0].operationId===window.todoFixture.calls[1].operationId),true);
  await page.getByRole("button",{name:"更多设置"}).click();
  await page.getByRole("button",{name:"AI 助手",exact:true}).click();
  await page.getByLabel("待办内容和要求").fill("重试场景");
  await page.getByRole("button",{name:"预览发送内容"}).click();
  await page.getByRole("button",{name:"确认发送（可能收费）"}).click();
  await page.getByText("建议预览 · 尚未保存").waitFor();
  await page.evaluate(()=>window.todoFixture.rejectAi=true);
  await page.getByRole("button",{name:"确认写入 1 项"}).click();
  await page.getByText(/AI 草案未写入/).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"添加待办",exact:true}).isEnabled(),true);
  await page.getByRole("button",{name:"更多设置"}).click();
  await page.getByRole("button",{name:"AI 助手",exact:true}).click();
  await page.getByLabel("待办内容和要求").fill("放弃结果");
  await page.evaluate(()=>{window.todoFixture.delayAi=true;window.todoFixture.rejectAi=false;});
  await page.getByRole("button",{name:"预览发送内容"}).click();
  await page.getByRole("button",{name:"确认发送（可能收费）"}).click();
  await page.getByRole("button",{name:"放弃结果"}).click();
  await page.getByText("已放弃此请求结果。").waitFor();
  await page.getByRole("button",{name:"预览发送内容"}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),3);
  assert.equal(await page.getByText("建议预览 · 尚未保存").count(),0);
  await page.evaluate(()=>{window.todoFixture.smartProposal={summary:"请确认截止日期和时间",date:"2026-12-24",dueTime:"10:00",actions:[]};});
  await page.getByLabel("待办内容和要求").fill("只提取日期，后天上午 10 点前交周报");
  await page.getByRole("button",{name:"预览发送内容"}).click();
  await page.getByText("将发送的待办（0 项）").waitFor();
  await page.getByRole("button",{name:"确认发送（可能收费）"}).click();
  assert.equal(await time.inputValue(),"10:00");
  const dateOnly=page.getByLabel("日期",{exact:true});
  await dateOnly.fill("");
  assert.ok(await time.isDisabled());
  await dateOnly.fill("2026-12-24");
  await time.fill("09:50");
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-ai-time.png")});
  await page.getByRole("button",{name:"使用此日期添加待办"}).click();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.aiCalls.at(-1).request.tasks),[]);
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),3);
  await page.getByRole("button",{name:"新任务日期：2026-12-24 09:50",exact:true}).waitFor();
  await add(page,"交周报");
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.at(-1).dueTime),"09:50");
  await page.getByRole("button",{name:"任务操作：重要事项"}).click();
  await page.getByRole("button",{name:"优先级：低",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.todoFixture.tasks.find(t=>t.id==="high").priority),"low");
  await page.close();
  console.log("PASS: compact priority/deadline modes, optional AI settings/key mock, selected outbound preview, cancellation, lost-receipt replay, editable confirmation and stale-plan recovery.");

}
async function testWindowDragging() {
  const page = await browser.newPage({viewport:{width:360,height:460}});
  await page.addInitScript(installDesktopFixture, []);
  await page.goto(base);
  await settled(page);
  let expected = 0;
  async function drag(x,y) {
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(55,72,{steps:5});
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.todoFixture.dragCount), ++expected);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), "");
  }
  for (const [width,height] of [[360,460],[320,340]]) {
    await page.setViewportSize({width,height});
    for (const y of [4,16,29]) await drag(width/2,y);
  }
  await page.mouse.click(160,16,{button:"right"});
  await page.locator(".pin svg").click();
  await page.getByRole("button",{name:"今天 0",exact:true}).click();
  const more = page.getByRole("button",{name:"更多设置"});
  await more.click();
  await page.getByRole("button",{name:"应用设置"}).click();
  await drag(160,3);
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await more.click();
  await page.getByRole("button",{name:"AI 助手",exact:true}).click();
  await drag(160,3);
  assert.equal(await page.evaluate(() => window.todoFixture.dragCount),expected);
  await page.close();
  console.log("PASS: title bar drag covers top padding without selecting text or intercepting controls.");
}

async function testFullListScrollbar() {
  const tasks = ["推进项目里程碑","准备明天的会议","确认三个设计细节","整理产品需求文档"].map((title,i) => ({
    id:String(i), title, dueDate:"2026-12-" + (24+i), dueTime:i===0?"23:59":null,
    completed:i===3, createdOrder:i+1, priority:"normal",
  }));
  for (const [width,colorScheme] of [[360,"dark"], [320,"light"]]) {
    const page = await browser.newPage({viewport:{width,height:460},colorScheme,timezoneId:"Asia/Shanghai"});
    page.setDefaultTimeout(5000);
    await page.addInitScript(installDesktopFixture,tasks);
    await page.clock.setFixedTime(new Date("2026-12-24T04:00:00Z"));
    await page.goto(base);
    await settled(page);
    const list = page.locator(".list-area");
    const menus = list.locator(".more-row");
    const first = await menus.first().boundingBox();
    await page.getByRole("button",{name:"已完成 1",exact:true}).click();
    assert.equal(await menus.count(),4);
    assert.ok(await list.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth));
    assert.equal((await menus.last().boundingBox()).x,first.x);

    await page.setViewportSize({width,height:340});
    const box = await list.boundingBox();
    assert.ok(box.x + box.width - (first.x + first.width) >= 12 && box.x + box.width <= width - 4);
    assert.equal((await menus.first().boundingBox()).x,first.x);
    await page.mouse.move(width/2,box.y+25);
    await page.mouse.wheel(0,48);
    await page.waitForFunction(() => document.querySelector(".list-area.scrolling")?.scrollTop > 0);
    await page.waitForFunction(() => !document.querySelector(".list-area.scrolling"));
    await list.evaluate(el => { el.scrollTop = 0; });
    const track = box.x + box.width - 6;
    await page.mouse.move(track,box.y + 14);
    await page.mouse.down();
    await page.mouse.move(track,box.y + box.height - 10,{steps:12});
    await page.mouse.up();
    await page.waitForFunction(() => {
      const el = document.querySelector(".list-area");
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    await menus.last().click();
    await page.getByRole("dialog",{name:"任务选项"}).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await menus.last().evaluate(el => document.activeElement === el));
    await page.close();
  }
  console.log("PASS: full list fits four rows, preserves menu positions and supports wheel, drag and focus return.");
}

async function testCompactScrollbar() {
  const tasks = Array.from({length:10}, (_,i) => ({
    id:String(i), title:"待办事项 " + i, dueDate:null, completed:i>=3, createdOrder:i+1,
  }));
  const page = await browser.newPage({viewport:{width:320,height:240},colorScheme:"dark"});
  page.setDefaultTimeout(5000);
  await page.addInitScript(installDesktopFixture,tasks);
  await page.goto(base);
  await settled(page);
  const button = name => page.getByRole("button",{name,exact:true});
  await button("切换到悬浮窗").click();
  const list = page.locator(".compact-scroll");
  const more = list.locator(".more-row").first();
  const before = await more.boundingBox();
  await button("已完成 7").click();
  const geometry = await list.evaluate(area => {
    const right = area.getBoundingClientRect().right;
    return {
      right, gap:right - area.querySelector(".more-row").getBoundingClientRect().right,
      undoGap:right - area.querySelector(".finished svg").getBoundingClientRect().right,
      fits:area.scrollWidth <= area.clientWidth && area.scrollHeight > area.clientHeight,
    };
  });
  assert.ok(geometry.fits && geometry.right <= 316 && geometry.gap >= 12 && geometry.undoGap >= 12, JSON.stringify(geometry));
  assert.equal((await more.boundingBox()).x, before.x);
  await page.mouse.move(150,110);
  await page.mouse.wheel(0,48);
  await page.waitForFunction(() => document.querySelector(".compact-scroll.scrolling")?.scrollTop > 0);
  await page.waitForFunction(() => !document.querySelector(".compact-scroll.scrolling"));
  await list.evaluate(area => {area.scrollTop = 0;});
  await button("任务操作：待办事项 0").click();
  await page.getByRole("dialog",{name:"任务选项"}).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length),0);
  await list.evaluate(area => { area.scrollTop = area.scrollHeight; });
  await button("切换到单项贴条").click();
  await page.setViewportSize({width:320,height:148});
  await button("切换到完整清单").waitFor();
  assert.ok(await list.evaluate(area => {
    const row = area.querySelector(".edge-row").getBoundingClientRect();
    const bounds = area.getBoundingClientRect();
    return area.scrollTop === 0 && row.top >= bounds.top && row.bottom <= bounds.bottom;
  }), "从已完成列表切到贴条后，应直接看到当前待办");
  await page.close();
  console.log("PASS: compact scrollbar clears row controls and preserves layout when expanding completed items.");
}


async function testIdleCollapse() {
  const page = await browser.newPage({viewport:{width:360,height:460},colorScheme:"dark"});
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(installDesktopFixture, {material:"liquidGlass",tasks:[
    {id:"a",title:"普通任务",dueDate:null,dueTime:null,completed:false,createdOrder:1},
    {id:"b",title:"紧急任务",dueDate:null,dueTime:null,priority:"high",completed:false,createdOrder:2},
  ]});
  await page.goto(base);
  await settled(page);
  const button=name=>page.getByRole("button",{name,exact:true});
  const input=page.getByRole("textbox",{name:"添加待办",exact:true});
  await page.locator(".todo").dispatchEvent("pointerleave",{pointerType:"mouse",buttons:0});
  await page.clock.fastForward(1200);
  assert.equal(await button("展开待办清单").count(),0,"the default must stay expanded");
  await button("更多设置").click();
  await button("应用设置").click();
  await button("智能收起").click();
  const dialog=page.getByRole("dialog",{name:"智能收起"});
  const delay = combo(dialog, "离开多久后生效");
  const opacity = combo(dialog, "闲置时内容不透明度");
  await dialog.getByLabel("离开后收起到屏幕边缘").check();
  assert.equal(await delay.getAttribute("value"), "1000");
  await openCombo(delay);
  await page.keyboard.press("ArrowDown");
  assert.ok(await delay.evaluate(el => document.activeElement === el));
  assert.equal(await delay.getAttribute("value"), "1000");
  if (process.env.TODO_SCREENSHOT) await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-select-idle-dark.png")});
  await page.keyboard.press("Escape");
  await assertComboClosed(delay);
  assert.ok(await dialog.isVisible());
  assert.equal(await delay.getAttribute("value"), "1000");
  await choose(delay, 500);
  await choose(opacity, 70);
  await dialog.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.autoHide),false);
  await button("智能收起").click();
  await dialog.getByLabel("离开后收起到屏幕边缘").check();
  assert.equal(await delay.getAttribute("value"), "1000");
  assert.equal(await opacity.getAttribute("value"), "100");
  await delay.press("Enter");
  await page.getByRole("listbox").waitFor();
  await page.keyboard.press("ArrowUp");
  assert.equal(await delay.getAttribute("value"), "1000");
  await page.keyboard.press("Enter");
  await assertComboClosed(delay);
  assert.ok(await dialog.isVisible());
  assert.equal(await delay.getAttribute("value"), "500");
  await choose(opacity, 70);
  await dialog.getByRole("button",{name:"确定"}).click();
  await page.evaluate(()=>{window.todoFixture.failPreferences=true;});
  await button("保存窗口设置").click();
  await page.getByText(/窗口设置保存失败/).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.autoHide),false);
  await page.evaluate(()=>{window.todoFixture.failPreferences=false;});
  await button("保存窗口设置").click();
  await input.waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.autoHide),true);
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.hideDelay),500);
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.idleOpacity),70);
  await page.locator(".todo").dispatchEvent("pointerleave",{pointerType:"mouse",buttons:0});
  await page.clock.fastForward(380);
  assert.equal(await button("展开待办清单").count(),0);
  await page.clock.fastForward(150);
  await button("展开待办清单").waitFor();
  assert.equal(await page.locator(".todo").evaluate(el=>getComputedStyle(el).opacity),"0.7");
  assert.match(await page.locator("#idle-count").textContent(),/^2 项未完成/);
  assert.equal(await page.locator(".idle-tab i").count(),1);
  await page.locator(".todo").dispatchEvent("pointerenter",{pointerType:"mouse",buttons:0});
  await page.clock.fastForward(150);
  assert.equal(await button("展开待办清单").count(),1);
  // The native frame can move away from the cursor during hover restoration.
  await page.evaluate(()=>{window.todoFixture.delayCollapse=true;window.todoFixture.pendingCollapse=[];});
  await page.clock.fastForward(180);
  await page.waitForFunction(()=>window.todoFixture.pendingCollapse.some(item=>!item.collapsed));
  await page.locator(".todo").dispatchEvent("pointerleave",{pointerType:"mouse",buttons:0});
  await page.evaluate(()=>{
    window.todoFixture.delayCollapse=false;
    window.todoFixture.pendingCollapse[0].resolve();
  });
  await input.waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.collapsed),false);
  await page.clock.fastForward(500);
  await button("展开待办清单").click();
  await input.waitFor();
  async function idleSettings() {
    await button("更多设置").click();
    await button("应用设置").click();
    await button("智能收起").click();
  }
  await idleSettings();
  await dialog.getByLabel("悬停展开").uncheck();
  await dialog.getByRole("button",{name:"确定"}).click();
  await button("保存窗口设置").click();
  await input.waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.hoverExpand),false);
  const leave = () => page.locator(".todo").dispatchEvent("pointerleave",{pointerType:"mouse",buttons:0});
  const enter = () => page.locator(".todo").dispatchEvent("pointerenter",{pointerType:"mouse",buttons:0});
  const tab = button("展开待办清单");
  await leave();
  await page.clock.fastForward(500);
  await tab.waitFor();
  await page.setViewportSize({width:48,height:64});
  assert.deepEqual(await tab.boundingBox(),{x:0,y:0,width:48,height:64});
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-tab.png")});
  await enter();
  await page.clock.fastForward(400);
  assert.ok(await tab.isVisible());
  await page.evaluate(()=>{window.todoFixture.failCollapse=true;});
  await tab.click();
  const retry=button("重试展开待办清单");
  await retry.waitFor();
  assert.deepEqual(await retry.boundingBox(),{x:0,y:0,width:48,height:64});
  await page.evaluate(()=>{window.todoFixture.failCollapse=false;});
  await retry.click();
  await page.setViewportSize({width:360,height:460});
  await input.waitFor();

  await input.focus();
  await page.evaluate(()=>{
    const f=window.todoFixture;
    f.delayCollapse=true;
    f.pendingCollapse=[];
  });
  await page.locator(".todo").dispatchEvent("pointerleave",{pointerType:"mouse",buttons:0});
  await page.clock.fastForward(500);
  await page.waitForFunction(()=>window.todoFixture.pendingCollapse?.some(item=>item.collapsed));
  await input.fill("编辑中没有被打断");
  await page.evaluate(()=>window.todoFixture.pendingCollapse.find(item=>item.collapsed).resolve());
  await page.waitForFunction(()=>window.todoFixture.pendingCollapse.some(item=>!item.collapsed));
  assert.ok(await input.evaluate(el=>document.activeElement===el),"draft focus lost during late fold");
  await page.evaluate(()=>window.todoFixture.pendingCollapse.find(item=>!item.collapsed).resolve());
  await page.waitForFunction(()=>window.todoFixture.collapsed===false && window.todoFixture.collapseCalls.includes(false));
  await input.waitFor();
  assert.equal(await input.inputValue(),"编辑中没有被打断");
  assert.ok(await input.evaluate(el=>document.activeElement===el));
  await input.fill("");
  await page.evaluate(()=>{window.todoFixture.delayCollapse=false;});
  await input.fill("编辑中的待办");
  await page.locator(".todo").dispatchEvent("pointerleave",{pointerType:"mouse",buttons:0});
  await page.clock.fastForward(700);
  assert.equal(await input.inputValue(),"编辑中的待办");
  await input.fill("");
  // Leaving while editing defers folding until the draft is cleared, without another leave.
  await page.clock.fastForward(550);
  await tab.click();
  const date = page.locator(".new-task .date-button");
  await date.click();
  await button("明天").click();
  await leave();
  await page.clock.fastForward(600);
  assert.ok(await input.isVisible());
  await date.click();
  await button("今天").click();
  await leave();
  await page.clock.fastForward(550);
  await tab.waitFor();
  await page.evaluate(()=>{window.todoFixture.menuRequested={type:"settings"};window.dispatchEvent(new Event("focus"));});
  await button("外观与窗口").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.collapsed),false,"tray settings restores the full frame first");
  await page.keyboard.press("Escape");
  await input.waitFor();
  await leave();
  await page.clock.fastForward(500);
  await tab.waitFor();
  await page.keyboard.press("Meta+Alt+KeyS");
  await button("悬浮窗选项").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.collapsed),false);
  await page.close();
  console.log("PASS: idle collapse settings, delay, urgent marker, hover and click restore, draft protection, and tray restoration.");
}

async function testWindowCycle(page, windows) {
  const primary = windows ? "Control" : "Meta";
  const shortcut = windows ? "Ctrl+Alt+S" : "⌘⌥S";
  const button = name => page.getByRole("button", {name, exact:true});
  const states = [
    ["full", "切换到悬浮窗", "缩为悬浮窗", 460],
    ["compact", "切换到单项贴条", "缩为单项贴条", 216],
    ["edge", "切换到完整清单", "恢复完整清单", 148],
  ];
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__, original = api.invoke;
    window.todoFixture.modeChanges = [];
    api.invoke = (command,args) => {
      if (command === "switch_display") window.todoFixture.modeChanges.push(args.display.mode);
      return original(command,args);
    };
  });
  const icon = await button("切换到悬浮窗").locator("svg path").getAttribute("d");
  for (const [mode, label, title, height] of states) {
    await page.setViewportSize({width:320, height});
    const next = button(label);
    assert.equal(await next.getAttribute("title"), title + " (" + shortcut + ")");
    assert.equal(await next.getAttribute("aria-keyshortcuts"), primary + "+Alt+S");
    assert.equal(await next.locator("svg path").getAttribute("d"), icon);
    if (mode !== "full") {
      const controls = page.locator(".compact-header button");
      assert.deepEqual(await controls.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
        ["切换悬浮排序：最重要", label, "悬浮窗选项"]);
      assert.ok(await controls.evaluateAll(nodes => nodes.every(node => {
        const r = node.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && node.contains(document.elementFromPoint(r.x + r.width/2,r.y + r.height/2));
      })), "排序和窗口操作均可直接点击");
    }
    if (mode === "edge") {
      assert.equal(await page.locator(".edge-row > button").count(), 0);
      assert.equal(await button("贴条选项").count(), 0);
      await button("悬浮窗选项").click();
      const menu = page.getByRole("dialog", {name:"悬浮窗选项",exact:true});
      assert.deepEqual(await menu.getByRole("button").allInnerTexts(),
        ["展开悬浮窗","恢复完整清单","贴到最近的边","悬浮窗设置"]);
      assert.ok(await menu.evaluate(panel => {
        const body = panel.firstElementChild;
        return panel.offsetTop >= 0 && panel.offsetTop + panel.offsetHeight <= innerHeight &&
          body.scrollWidth <= body.clientWidth && body.scrollHeight <= body.clientHeight;
      }), "320×148 贴条中悬浮窗选项全部可见");
      await page.keyboard.press(primary + "+Alt+KeyS");
      assert.ok(await menu.isVisible(), "选项菜单打开时快捷键不应切换窗口");
      await page.keyboard.press("Escape");
    }
    await next.click();
  }
  await page.setViewportSize({width:320,height:460});
  await button("切换到悬浮窗").waitFor();
  const changes = () => page.evaluate(() => window.todoFixture.modeChanges.splice(0));
  assert.deepEqual(await changes(), ["compact","edge","full"]);

  // Keep both modifiers held across two full cycles, without clicking to refocus.
  await page.keyboard.down(primary);
  await page.keyboard.down("Alt");
  for (let round=0; round<2; round++) {
    for (const label of ["切换到单项贴条","切换到完整清单","切换到悬浮窗"]) {
      await page.keyboard.down("KeyS");
      await button(label).waitFor();
      await page.keyboard.down("KeyS"); // OS auto-repeat must not advance again.
      await page.keyboard.up("KeyS");
    }
    assert.deepEqual(await changes(), ["compact","edge","full"]);
  }
  await page.keyboard.up("Alt");
  await page.keyboard.up(primary);
}

async function testTrayAndWindowKeys() {
  for (const material of ["liquidGlass", "mica"]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 460 } });
    page.setDefaultTimeout(5000);
    await page.addInitScript(installDesktopFixture, { material, tasks: [] });
    await page.goto(base);
    await settled(page);
    await testWindowCycle(page, material === "mica");
    const button = name => page.getByRole("button", { name, exact: true });
    const tray = action => page.evaluate(value => {
      window.todoFixture.menuRequested = value;
      window.dispatchEvent(new Event("focus"));
    }, action);
    const settings = button("外观与窗口");
    const toggle = () => page.keyboard.press(material === "mica" ? "Control+Alt+KeyS" : "Meta+Alt+KeyS");
    const input = page.getByRole("textbox", { name: "添加待办", exact: true });
    await input.fill("待保存的草稿");
    await toggle();
    assert.equal(await input.inputValue(), "待保存的草稿");
    await input.fill("");
    await tray({type:"settings"});
    await settings.waitFor();
    await page.keyboard.press("Escape");
    await input.waitFor();
    await tray({type:"settings"});
    await settings.waitFor();
    await button("2 项").click();
    await tray({type:"mode",mode:"edge"});
    await button("继续编辑").waitFor();
    await page.keyboard.press("Escape");
    await button("继续编辑").waitFor({state:"hidden"});
    assert.equal(await button("2 项").getAttribute("aria-pressed"),"true");
    await page.keyboard.press("Escape");
    await button("放弃并关闭").click();
    await input.waitFor();
    assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.count),3);
    await button("切换到悬浮窗").click();
    await button("切换到单项贴条").waitFor();
    await toggle();
    await button("切换到完整清单").waitFor();
    await toggle();
    await input.waitFor();
    await toggle();
    await button("切换到单项贴条").waitFor();
    await tray({type:"settings"});
    await settings.waitFor();
    await tray({type:"show"});
    await button("切换到单项贴条").waitFor();
    await tray({type:"settings"});
    await settings.waitFor();
    await button("2 项").click();
    await tray({type:"mode",mode:"edge"});
    await button("放弃并关闭").click();
    await button("切换到完整清单").waitFor();
    await tray({type:"settings"});
    await settings.waitFor();
    await tray({type:"mode",mode:"full"});
    await input.waitFor();
    const configure=button("配置窗口循环快捷键");
    const key=combo(page, "窗口循环按键");
    const globalSwitch=page.getByLabel("在其他应用中也能切换");
    const save=button("保存循环快捷键");
    const chord=material==="mica"?"Control+Alt+KeyK":"Meta+Alt+KeyK";
    const globalPress=index=>page.evaluate(index=>window.todoFixture.cycleHandler({index,message:null}),index);
    await tray({type:"settings"});
    await configure.click();
    assert.equal(await key.getAttribute("value"),"S");
    assert.equal(await globalSwitch.isChecked(),false);
    await choose(key, "K");
    await page.keyboard.press("Escape");
    await configure.click();
    assert.equal(await key.getAttribute("value"),"S");
    await choose(key, "K");
    await save.click();
    await button("关闭").click();
    await toggle();
    assert.ok(await input.isVisible());
    assert.equal(await button("切换到悬浮窗").getAttribute("aria-keyshortcuts"),chord.replace("KeyK","K"));
    await page.keyboard.press(chord);
    await button("切换到单项贴条").waitFor();
    await page.keyboard.press(chord);
    await button("切换到完整清单").waitFor();
    await page.keyboard.press(chord);
    await input.waitFor();
    await tray({type:"settings"});
    await configure.click();
    await page.evaluate(()=>{ window.todoFixture.occupiedKey="F8"; });
    await choose(key, "F8");
    await globalSwitch.check();
    await save.click();
    await page.getByText(/快捷键已被占用/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.cycle.config),{enabled:false,key:"K"});
    await choose(key, "K");
    if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-cycle-"+material+".png")});
    await save.click();
    await globalPress(0);
    assert.ok(await settings.isVisible());
    await button("关闭").click();
    await page.evaluate(()=>window.todoFixture.modeChanges.length=0);
    await page.keyboard.press(chord);
    assert.ok(await input.isVisible());
    await globalPress(1);
    await button("切换到单项贴条").waitFor();
    await globalPress(2);
    await page.keyboard.press(chord);
    await button("切换到完整清单").waitFor();
    await globalPress(3);
    await input.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.modeChanges),["compact","edge","full"],
      "全局热键和本地按键事件同时到达时每次只能切换一次");
    await tray({type:"settings"});
    if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-modes-"+material+".png")});
    await configure.click();
    assert.equal(await key.getAttribute("value"),"K");
    assert.ok(await globalSwitch.isChecked());
    await page.evaluate(()=>{window.todoFixture.failRebind=true;});
    await choose(key, "F9");
    await save.click();
    await page.getByText(/无法恢复原快捷键/).waitFor();
    await page.keyboard.press("Escape");
    await button("关闭").click();
    await page.keyboard.press(chord);
    await button("切换到单项贴条").waitFor();
    await tray({type:"mode",mode:"full"});
    await input.waitFor();
    await page.evaluate(()=>{window.todoFixture.failRebind=false;});
    await tray({type:"settings"});
    await configure.click();
    await choose(key, "");
    await save.click();
    await button("关闭").click();
    await globalPress(4);
    await page.keyboard.press(chord);
    await toggle();
    assert.ok(await input.isVisible());
    assert.equal(await button("切换到悬浮窗").getAttribute("aria-keyshortcuts"),null);
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.shortcutSaves),[]);
    await page.close();
  }
  console.log("PASS: tray navigation, discard/cancel, 320×148 menus, macOS/Windows icon and keyboard cycles, key repeat and duplicate local/global events.");
}

async function testClearCompleted() {
  for (const mode of ["full", "compact", "edge"]) {
    const page = await browser.newPage({viewport:{width:360,height:460},colorScheme:mode==="full"?"light":"dark"});
    page.setDefaultTimeout(5000);
    const seed = ["整理设计评审材料", "确认会议时间", "订好车票"].map((title,index)=>({
      id:String(index),title,createdOrder:index+1,completed:index>0,priority:"normal",dueDate:null,dueTime:null
    }));
    await page.addInitScript(installDesktopFixture,seed);
    await page.goto(base);
    await settled(page);
    const button=name=>page.getByRole("button",{name,exact:true});
    if (mode!=="full") {
      if (mode==="edge") await button("更多设置").click();
      await button(mode==="compact"?"切换到悬浮窗":"缩为边角贴条").click();
      await page.setViewportSize({width:320,height:148});
    }
    const clear=button("清空已完成事项");
    assert.equal(await clear.count(),0);
    if (mode==="edge") await assertCompletedToggleReachable(button("已完成 2"));
    await button("已完成 2").click();
    await clear.waitFor();
    const capture=async suffix=>{
      if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-"+mode+suffix+".png")});
    };
    await page.mouse.move(1,1);
    await capture("-clear");
    await clear.click();
    await button("取消").waitFor();
    assert.ok(await button("确认清空").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await capture("-confirm");
    await page.keyboard.press("Escape");
    await clear.click();
    await button("取消").click();
    assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),0);
    if(mode==="full") {
      await clear.click();
      await page.evaluate(()=>window.todoFixture.tasks[1].title="更新后的标题");
      await button("确认清空").click();
      await page.getByText(/重新确认清空/).waitFor();
      assert.equal(await page.evaluate(()=>window.todoFixture.tasks.length),3);
      await button("关闭").click();
      await page.evaluate(()=>window.todoFixture.failAfterCommit=true);
    }
    const original=await page.evaluate(()=>window.todoFixture.tasks);
    await clear.click();
    await button("确认清空").click();
    if(mode==="full") {
      await button("重试保存").click();
      const ids=await page.evaluate(()=>window.todoFixture.calls.slice(-2).map(call=>call.operationId));
      assert.equal(ids[0],ids[1]);
    }
    await button("撤销").waitFor();
    assert.equal(await page.locator(".completed-toggle").count(),0);
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.tasks),[seed[0]]);
    await button("撤销").click();
    await clear.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.todoFixture.tasks),original);
    await page.close();
  }
  console.log("PASS: clear/undo, conflicts, lost receipts, cancel and smallest floating modes.");
}

async function testFloatingPreferences() {
  const tasks = ["整理周报","喝水","准备会议纪要"].map((title,i) => ({
    id:String(i), title, dueDate:["2026-12-26","2026-12-24","2026-12-25"][i],
    priority:i===0?"high":"normal", completed:false, createdOrder:i+1,
  }));
  const page = await browser.newPage({viewport:{width:360,height:460},colorScheme:"dark"});
  page.setDefaultTimeout(5000);
  await page.addInitScript(installDesktopFixture,tasks);
  await page.clock.setFixedTime(new Date("2026-12-25T04:00:00Z"));
  await page.goto(base);
  await settled(page);
  const button = name => page.getByRole("button",{name,exact:true});
  const capture = async name => {
    if (!process.env.TODO_SCREENSHOT) return;
    await page.mouse.move(1,1);
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
    await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-"+name+".png")});
  };
  for (const [count,height] of [[3,216],[2,174],[1,148]]) {
    await button("更多设置").click();
    await button("应用设置").click();
    await button("最近截止").click();
    await button(count+" 项").click();
    await page.getByRole("checkbox",{name:/自动吸附/}).check();
    const corner=combo(page, "吸附位置");
    if (count===3) {
      assert.equal(await corner.locator(".select-title").innerText(),"最近的边");
      await capture("nearest");
      await choose(corner, "topRight");
      await button("悬浮窗 精简置顶").click();
      assert.equal(await page.locator('.mode-grid [aria-pressed=true]').innerText(),"悬浮窗");
      await capture("mode-choice");
      await button("保存并切换到悬浮窗").click();
    } else {
      await button("保存窗口设置").click();
      assert.equal(await button("切换到悬浮窗").getAttribute("aria-description"),"最近截止 · 最多 "+count+" 项");
      if (count===2) await capture("compact-action");
      await button("切换到悬浮窗").click();
    }
    await page.setViewportSize({width:320,height});
    await button("切换悬浮排序：最近截止").waitFor();
    const prefs = await page.evaluate(()=>window.todoFixture.prefs.display);
    assert.deepEqual([prefs.mode,prefs.focus,prefs.count,prefs.snapEdge],["compact","deadline",count,true]);
    assert.equal(prefs.snapCorner,"topRight");
    assert.deepEqual(await page.locator(".compact-title").allTextContents(),["喝水","准备会议纪要","整理周报"].slice(0,count));
    assert.ok(await page.locator(".compact-scroll").evaluate(el=>el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth));
    await capture("compact-"+count);
    await button("悬浮窗选项").click();
    await button("恢复完整清单").click();
    await page.setViewportSize({width:360,height:460});
    await settled(page);
  }
  await button("更多设置").click();
  await button("缩为边角贴条").click();
  await button("切换到完整清单").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.mode),"edge");
  assert.equal(await page.locator(".focus-task-name").innerText(),"喝水");
  await page.close();
  console.log("PASS: saved floating count, ordering, snap preference and direct menu actions at 148/174/216px.");
}

async function testWindowModes() {
 const page=await browser.newPage({viewport:{width:360,height:460},timezoneId:"Asia/Shanghai"});
 const long="这是一条非常长的中文重要待办事项需要保留逾期状态并能够返回完整清单进行编辑";
 await page.addInitScript(installDesktopFixture,{tasks:[
 {id:"important",title:long,dueDate:"2026-12-21",completed:false,createdOrder:1,priority:"high"},
 {id:"deadline",title:"更早截止的普通事项",dueDate:"2026-12-20",completed:false,createdOrder:2,priority:"normal"},
 ],material:"mica"});
 await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
 await page.goto(base);await settled(page);
 await page.getByRole("textbox",{name:"添加待办",exact:true}).fill("行内输入未提交");
 await page.getByRole("button",{name:"切换到悬浮窗"}).click();
 await page.getByText("请先保存或取消待办草稿，再切换窗口").waitFor();
 await page.getByRole("button",{name:"更多设置"}).click();
 await page.getByRole("button",{name:"应用设置"}).click();
 await page.getByRole("button",{name:"悬浮窗 精简置顶"}).click();
 await page.getByText("请先返回清单保存或取消待办草稿，再切换窗口。").waitFor();
 assert.ok(await page.getByRole("button",{name:"保存窗口设置"}).isDisabled());
 await page.getByRole("button",{name:"关闭",exact:true}).click();
 await page.getByRole("button",{name:"放弃并关闭"}).click();
 assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.mode),"full");
 assert.equal(await page.getByRole("textbox",{name:"添加待办",exact:true}).inputValue(),"行内输入未提交");
 await page.getByRole("textbox",{name:"添加待办",exact:true}).fill("");
 await page.getByRole("button",{name:"切换到悬浮窗"}).click();
 await page.getByText("专注待办", {exact:true}).waitFor({state:"attached"});
 await page.setViewportSize({width:320,height:180});
 assert.equal(await page.locator(".compact-title").count(),2);
 await page.getByRole("button",{name:"切换到单项贴条",exact:true}).click();
 await page.getByText("单项贴条",{exact:true}).waitFor({state:"attached"});
 await page.setViewportSize({width:320,height:148});
 assert.equal(await page.locator(".compact-title").count(),1);
 assert.equal(await page.locator(".focus-task-name").getAttribute("title"),long);
 assert.match(await page.locator(".compact-title small").innerText(),/逾期/);
 const fits=await page.locator(".focus-task-name").evaluate(el=>el.dataset.overflow==="true"&&getComputedStyle(el).textOverflow==="ellipsis");
 assert.equal(fits,true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
 if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-edge.png")});
 await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
 await page.getByRole("button",{name:"贴到最近的边"}).click();
 assert.equal(await page.evaluate(()=>window.todoFixture.snapCount),1);
 assert.equal(await page.getByRole("dialog",{name:"悬浮窗选项",exact:true}).count(),0);
 assert.equal(await page.getByRole("button",{name:"悬浮窗选项",exact:true}).evaluate(el=>document.activeElement===el),true);
 assert.equal(await page.getByText("请先保存或取消待办草稿，再切换窗口").count(),0);
 await page.getByRole("button",{name:"切换悬浮排序：最重要",exact:true}).click();
 await page.getByRole("button",{name:"最近截止"}).click();
 await page.getByText("更早截止的普通事项",{exact:true}).waitFor();
 await page.getByRole("checkbox",{name:"完成：更早截止的普通事项"}).click();
 await page.getByText(long,{exact:true}).waitFor();
 await page.getByRole("checkbox",{name:"完成："+long}).click();
 await page.getByText(/暂无符合条件的待办/).waitFor();
 await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
 await page.getByRole("button",{name:"展开悬浮窗"}).click();await page.getByText("专注待办",{exact:true}).waitFor({state:"attached"});
 await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
 await page.getByRole("button",{name:"恢复完整清单"}).click();await page.getByRole("textbox",{name:"添加待办",exact:true}).waitFor();
 await page.setViewportSize({width:360,height:460});
 await page.evaluate(()=>window.todoFixture.menuRequested={type:"mode",mode:"edge"});
 await page.getByText("单项贴条",{exact:true}).waitFor({state:"attached"});
 assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.mode),"edge");
 await page.getByRole("button",{name:"展开清单"}).click();await page.getByRole("textbox",{name:"添加待办",exact:true}).waitFor();
 await page.close();
 console.log("PASS: three window modes, preserved draft, single-task priority/deadline, long title/overdue at 320x148, explicit snap, completion/empty/full recovery, tray mode intent (native IPC mocked).");
}
async function testLongTitles(){
 const page=await browser.newPage({viewport:{width:360,height:460},timezoneId:"Asia/Shanghai",reducedMotion:"no-preference"});
 const long="重要中文任务：".concat("需要完整查看的事项与 mixed English 123 ".repeat(50));
 const medium="这是一条中等长度的标题用于检查窗口宽度变化时停止滚动";
 await page.addInitScript(installDesktopFixture,{tasks:[
 {id:"long",title:long,dueDate:"2026-12-21",completed:false,createdOrder:1,priority:"high"},
 {id:"short",title:"短标题",dueDate:null,completed:false,createdOrder:2,priority:"normal"},
 {id:"medium",title:medium,dueDate:null,completed:false,createdOrder:3,priority:"normal"}
 ],material:"liquidGlass"});
 await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
 await page.goto(base);await settled(page);
 await page.getByRole("button",{name:"切换到悬浮窗"}).click();await page.getByText("专注待办",{exact:true}).waitFor({state:"attached"});
 await page.setViewportSize({width:320,height:240});
 const title=page.locator(".focus-task-name").first();
 await page.waitForFunction(()=>document.querySelector(".focus-task-name")?.dataset.running==="true");
 assert.equal(await page.locator(".focus-task-name").nth(1).getAttribute("data-running"),"false");
 assert.equal(await page.locator(".focus-task-name").nth(1).getAttribute("data-overflow"),"false");
 assert.equal(await page.locator(".focus-task-name").nth(1).getAttribute("aria-disabled"),"true");
 await page.waitForFunction(()=>[...document.querySelectorAll(".focus-task-name")].find(el=>el.title.includes("中等长度"))?.dataset.running==="true");
 await page.setViewportSize({width:1100,height:240});
 await page.waitForFunction(()=>[...document.querySelectorAll(".focus-task-name")].find(el=>el.title.includes("中等长度"))?.dataset.running==="false");
 await page.setViewportSize({width:320,height:240});
 const baseline=await page.evaluate(()=>window.todoFixture.calls.length);
 await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
 await page.getByRole("button",{name:"缩为单项贴条"}).click();await page.getByText("单项贴条",{exact:true}).waitFor({state:"attached"});
 await page.setViewportSize({width:320,height:180});
 await page.waitForFunction(()=>document.querySelector(".focus-task-name")?.dataset.running==="true");
 await page.mouse.move(300,160);
 await page.waitForFunction(()=>{const a=document.querySelector(".moving-title")?.getAnimations()[0];return a&&a.currentTime>2700;});
 const transform=await title.locator(".moving-title").evaluate(el=>getComputedStyle(el).transform);
 assert.notEqual(transform,"matrix(1, 0, 0, 1, 0, 0)");
 const meta=await page.locator(".compact-title small").innerText();
 assert.match(meta,/逾期.*高优先级/);
 await title.hover();
 await page.waitForFunction(()=>document.querySelector(".moving-title")?.getAnimations()[0]?.playState==="paused");
 await title.focus();
 await page.mouse.move(300,160);
 assert.equal(await title.locator(".moving-title").evaluate(el=>el.getAnimations()[0]?.playState),"paused");
 await title.press("Enter");
 const dialog=page.getByRole("dialog",{name:"待办全文"});
 await dialog.waitFor();
 await page.waitForFunction(()=>document.activeElement?.classList.contains("title-preview-body"));
 assert.equal(await dialog.locator(".title-preview-body").textContent(),long);
 assert.ok(await dialog.locator(".title-preview-body").evaluate(el=>el.scrollHeight>el.clientHeight));
 assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),baseline);
 if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-title-preview.png")});
 await dialog.locator(".title-preview-body").focus();
 await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
 assert.equal(await title.evaluate(el=>document.activeElement===el),true);
 await title.press("Space");await dialog.waitFor();
 await page.locator(".title-preview-backdrop").click({position:{x:2,y:2}});await dialog.waitFor({state:"detached"});
 await page.emulateMedia({reducedMotion:"reduce"});
 await page.waitForFunction(()=>document.querySelector(".focus-task-name")?.dataset.running==="false");
 await page.emulateMedia({reducedMotion:"no-preference"});
 await page.waitForFunction(()=>document.querySelector(".focus-task-name")?.dataset.running==="true");
 await page.getByRole("button",{name:"悬浮窗选项",exact:true}).click();
 await page.getByRole("button",{name:"悬浮窗设置"}).click();await page.setViewportSize({width:360,height:460});
 await page.getByLabel("悬浮窗长标题自动缓慢滚动").uncheck();
 await page.getByRole("button",{name:"保存窗口设置"}).click();await page.setViewportSize({width:320,height:180});
 await page.getByText("单项贴条",{exact:true}).waitFor({state:"attached"});
 assert.equal(await page.evaluate(()=>window.todoFixture.prefs.display.marqueeTitles),false);
 await page.waitForFunction(()=>document.querySelector(".focus-task-name")?.dataset.running==="false");
 await title.click();await dialog.waitFor();
 await dialog.getByRole("button",{name:"在完整清单打开"}).click();
 await page.setViewportSize({width:360,height:460});
 await page.getByRole("button",{name:"修改："+long}).waitFor();
 assert.equal(await page.getByRole("button",{name:"修改："+long}).evaluate(el=>document.activeElement===el),true);
 assert.equal(await page.getByRole("textbox",{name:"修改任务标题"}).count(),0);
 assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),baseline);
 await page.close();
 console.log("PASS: overflow-only measured animation, short static, title-only motion, reduced-motion, hover/focus pause, accessible full title preview, no task writes, persisted off switch, exact full-list target.");
}
async function testUpdater() {
  const page=await browser.newPage({viewport:{width:360,height:460},timezoneId:"Asia/Shanghai"});
  await page.addInitScript(installDesktopFixture,{tasks:[{id:"edit-protect",title:"编辑保护项",dueDate:null,completed:false,createdOrder:1,priority:"normal"}],material:"liquidGlass",update:{enabled:true,reason:null,autoCheck:false}});
  await page.goto(base);await settled(page);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.updateCalls),[]);
  const open=async()=>{await page.getByRole("button",{name:"更多设置"}).click();await page.getByRole("button",{name:"应用设置"}).click();await page.getByRole("button",{name:"关于",exact:true}).click();await page.getByText("当前版本 0.1.0").waitFor();};
  await open();
  await page.getByLabel("每次启动时后台检查更新").check();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.updateCalls),[]);
  for(const [result,message] of [["offline","更新服务暂不可用"],["unsupported","不支持当前安装包"],["badManifest","更新清单格式无效"],["older","不允许降级"],["none","暂无稳定公开版本"],["current","已是最新正式版本"]]){
    await page.evaluate(value=>window.todoFixture.updateResult=value,result);
    await page.getByRole("button",{name:"检查更新",exact:true}).click();
    await page.getByText(message,{exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"确认下载"}).count(),0);
  }
  await page.evaluate(()=>window.todoFixture.updateResult="available");
  await page.getByRole("button",{name:"检查更新",exact:true}).click();
  await page.getByText("发现新版本 0.2.0",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.updateCalls.includes("download")),false);
  assert.equal(await page.getByRole("button",{name:"确认备份、安装并重启"}).count(),0);
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("button",{name:"修改：编辑保护项"}).click();
  const editor=page.getByRole("textbox",{name:"修改任务标题"});
  await editor.fill("未提交行草稿");
  await editor.dispatchEvent("compositionstart");
  await page.getByRole("button",{name:"查看更新"}).evaluate(button=>button.click());
  assert.equal(await editor.inputValue(),"未提交行草稿");
  await page.getByText("请先完成或取消正在编辑的事项",{exact:true}).waitFor();
  await editor.dispatchEvent("compositionend");
  await editor.press("Escape");
  await open();
  await page.getByRole("button",{name:"确认下载"}).click();
  await page.getByText(/正在下载/).waitFor();
  await page.getByRole("button",{name:"取消更新"}).click();
  await page.getByText("已取消更新",{exact:true}).waitFor();
  await page.getByRole("button",{name:"检查更新",exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.installs),0);
  await page.getByRole("button",{name:"检查更新",exact:true}).click();
  await page.getByText("发现新版本 0.2.0",{exact:true}).waitFor();
  await page.evaluate(()=>window.todoFixture.signatureFail=true);
  await page.getByRole("button",{name:"确认下载"}).click();
  await page.getByText(/数字签名或绑定版本不匹配/).waitFor();
  assert.equal(await page.getByRole("button",{name:"确认备份、安装并重启"}).count(),0);
  assert.equal(await page.evaluate(()=>window.todoFixture.installs),0);
  await page.evaluate(()=>window.todoFixture.signatureFail=false);
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("textbox",{name:"添加待办",exact:true}).fill("未保存草稿");
  await open();
  await page.getByRole("button",{name:"检查更新",exact:true}).click();
  await page.getByRole("button",{name:"确认下载"}).click();
  await page.getByRole("button",{name:"确认备份、安装并重启"}).waitFor();
  assert.equal(await page.getByRole("button",{name:"确认备份、安装并重启"}).isEnabled(),false);
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("textbox",{name:"添加待办",exact:true}).fill("");
  await page.locator(".new-task .date-button").click();
  await page.getByRole("button",{name:"添加时间"}).click();
  await page.getByLabel("截止时间",{exact:true}).fill("17:20");
  await page.getByRole("button",{name:"确定",exact:true}).click();
  await open();
  assert.ok(await page.getByRole("button",{name:"确认备份、安装并重启"}).isDisabled());
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await page.locator(".new-task .date-button").click();
  await page.getByRole("button",{name:"清除日期"}).click();
  await open();
  await page.evaluate(()=>window.todoFixture.backupFail=true);
  await page.getByRole("button",{name:"确认备份、安装并重启"}).click();
  await page.getByText("升级备份失败，未安装",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.installs),0);
  await page.evaluate(()=>window.todoFixture.backupFail=false);
  await page.getByRole("button",{name:"检查更新",exact:true}).click();
  await page.getByRole("button",{name:"确认下载"}).click();
  await page.getByRole("button",{name:"确认备份、安装并重启"}).waitFor();
  const installButton=page.getByRole("button",{name:"确认备份、安装并重启"});
  // The main window has no drafts, but the independent quick-entry window
  // may have typed or composing input, a write in flight, or a hidden retry.
  await page.evaluate(()=>window.todoFixture.updateStatus.quickEntryBlocked=true);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="确认备份、安装并重启")?.disabled===true);
  assert.equal(await installButton.isEnabled(),false,"quick-entry blocks update installation");
  await page.getByText("请先处理快速录入窗，再安装更新",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.installs),0);
  await page.evaluate(()=>window.todoFixture.updateStatus.quickEntryBlocked=false);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="确认备份、安装并重启")?.disabled===false);
  // Poll results can go stale. The authoritative native install guard still
  // rejects without consuming the downloaded update or creating a backup.
  const beforeRace=await page.evaluate(()=>({attempts:window.todoFixture.installAttempts,calls:[...window.todoFixture.updateCalls]}));
  await page.evaluate(()=>{window.todoFixture.updateStatus.quickEntryBlocked=true;document.querySelectorAll("button").forEach(b=>{if(b.textContent==="确认备份、安装并重启")b.click()});});
  await page.waitForFunction(n=>window.todoFixture.installAttempts===n+1,beforeRace.attempts);
  await page.getByText(/请先处理快速录入窗，再安装更新/).first().waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.installs),0);
  assert.equal(await page.evaluate(()=>window.todoFixture.updateStatus.phase),"ready");
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.updateCalls),beforeRace.calls);
  await page.evaluate(()=>window.todoFixture.updateStatus.quickEntryBlocked=false);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="确认备份、安装并重启")?.disabled===false);
  await page.getByText(/请先处理快速录入窗，再安装更新/).waitFor({state:"hidden"});
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-update.png")});
  await page.evaluate(()=>window.todoFixture.holdInstall=true);
  await page.getByRole("button",{name:"确认备份、安装并重启"}).click();
  await page.waitForFunction(()=>!!window.todoFixture.resumeInstall);
  for(const name of ["关闭","外观与窗口","本机快照","取消更新"]) {
    assert.ok(await page.getByRole("button",{name,exact:true}).isDisabled(),name);
  }
  await page.evaluate(()=>window.todoFixture.resumeInstall());
  await page.waitForFunction(()=>window.todoFixture.installs===1);
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.updateCalls.slice(-2)),["backup","install"]);
  await page.close();
  const auto=await browser.newPage({viewport:{width:360,height:460}});
  await auto.addInitScript(installDesktopFixture,{tasks:[],material:"opaque",update:{enabled:true,reason:null,autoCheck:true}});
  await auto.goto(base);await settled(auto);
  await auto.waitForFunction(()=>window.todoFixture.updateCalls.length===1);
  assert.deepEqual(await auto.evaluate(()=>window.todoFixture.updateCalls),["check"]);
  await auto.close();
  console.log("PASS: updater opt-in, offline/no-release/current/unsupported/bad-manifest/downgrade, download confirmation, cancel, signature failure, unsaved draft protection, backup failure, explicit installation ordering (synthetic IPC only).");
}
async function testLegacyEffectRecovery() {
  const page = await browser.newPage({viewport:{width:320,height:460}});
  await page.addInitScript(installDesktopFixture, []);
  await page.goto(base);
  await settled(page);
  const button = name => page.getByRole("button",{name,exact:true});
  const stored = () => page.evaluate(async () => (await import("/src/reminders.ts")).loadEffect());
  for (const previous of [{html:"<span>⏰</span>"}, {effect:"bomb",palette:"rose",duration:3.5,count:28}]) {
    await page.evaluate(value => {
      localStorage.removeItem("todo-reminder-library-v1");
      localStorage.setItem("todo-reminder-effect-v1", JSON.stringify(value));
    },previous);
    assert.deepEqual(await stored(),previous);
    for (const name of ["更多设置","应用设置","提醒","提醒动效","光环","保存动效","关闭"]) await button(name).click();
    assert.equal((await stored()).effect,"ring");
    for (const name of ["更多设置","应用设置","提醒","预览旧版动效"]) await button(name).click();
    assert.equal((await stored()).effect,"ring");
    await button("保存动效").click();
    await button("关闭").click();
    assert.deepEqual(await stored(),previous);
  }
  await page.close();
  console.log("PASS: restore legacy card and particle effects after saving a different selection.");
}
async function testReminders() {
  const context = await browser.newContext({ viewport: { width: 320, height: 340 }, colorScheme: "dark" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(installDesktopFixture, []);
  await page.goto(base);
  await settled(page);
  const button = name => page.getByRole("button", {name, exact: true});
  await button("更多设置").click();
  await button("应用设置").click();
  await button("提醒").click();
  for (const name of ["JSON", "HTML"]) assert.equal(await button(name).count(),0);
  {
    await button("AI 生成").click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({state:"hidden"});
    assert.ok(await button("AI 生成").isVisible());
    assert.equal(await page.locator(".settings-panel :focus-visible").count(), 0);
  }
  await button("AI 生成").focus();
  await page.keyboard.press("Enter");
  await page.getByLabel("动效描述").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({state:"hidden"});
  assert.ok(await button("AI 生成").evaluate(el=>el===document.activeElement && el.matches(":focus-visible")));
  await page.keyboard.press("Shift+F6");
  await page.keyboard.press("F6");
  assert.equal(await page.evaluate(() => window.todoFixture.visits),1);
  const toggle = page.getByRole("checkbox", {name:"到期提醒"});
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  assert.equal(await page.evaluate(() => window.todoFixture.reminders), true);
  const picker = button("提醒动效");
  const gallery = page.getByRole("dialog", {name:"选择提醒动效"});
  const choices = gallery.locator(".pick");
  const chosen = () => picker.getAttribute("title");
  async function openGroup(name) {
    await picker.click();
    await gallery.getByRole("group").getByRole("button",{name}).click();
  }
  async function pick(name, group="内置") {
    await openGroup(group);
    await gallery.getByRole("button",{name,exact:true}).click();
  }
  await picker.focus();
  await page.keyboard.press("ArrowDown");
  await gallery.waitFor();
  assert.equal(await choices.count(),8);
  assert.equal(await gallery.locator(".pick:focus").getAttribute("aria-label"),"光环");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await gallery.locator(".pick:focus").getAttribute("aria-label"),"炸弹");
  await page.keyboard.press("Escape");
  await gallery.waitFor({state:"hidden"});
  assert.equal(await chosen(),"光环");
  assert.ok(await picker.evaluate(el=>document.activeElement===el));
  await page.setViewportSize({width:360,height:500});
  if(process.env.TODO_SCREENSHOT){
    await picker.click();
    await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-picker.png")});
    await button("关闭动效库").click();
  }
  for (const [id,label] of [["nova","超新星"],["blizzard","风雪夜"],["hyperspace","星际跃迁"]]) {
    await pick(label);
    assert.equal(await chosen(), label);
    await button("全屏预览").click();
    const preset = await page.evaluate(async id => {
      const {scenePresets} = await import("/src/scenePresets.ts");
      const {parseEffect} = await import("/src/reminderEffect.ts");
      return parseEffect(scenePresets.find(item => item.id === id).effect);
    }, id);
    assert.equal(preset.effect, "scene");
    assert.deepEqual(await page.evaluate(() => window.todoFixture.previewEffect), preset, id);
    if (id === "nova") {
      await button("保存动效").click();
      await button("动效已保存").waitFor();
      await button("关闭").click();
      await button("更多设置").click();
      await button("应用设置").click();
      await button("提醒").click();
      assert.equal(await chosen(), label);
      if (process.env.TODO_SCREENSHOT) {
        await sleep(1650);
        await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png", "-nova.png")});
      }
    }
  }
  const tune = page.getByRole("dialog",{name:"动效微调"});
  const tuneText = tune.getByLabel("粒子文字");
  await button("微调").click();
  await tuneText.fill("这条文字实在是太长了根本没法展示");
  assert.ok(await button("应用到预览").isDisabled());
  await tuneText.fill("休息一下");
  await button("冰蓝").click();
  await tune.getByLabel("粒子密度").press("End");
  await tune.getByLabel("播放时长").press("End");
  assert.ok(await tune.evaluate(el=>el.scrollWidth<=el.clientWidth && el.clientHeight<=innerHeight));
  if (process.env.TODO_SCREENSHOT) {
    await sleep(160);
    await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-tune.png")});
  }
  await button("应用到预览").click();
  await button("全屏预览").click();
  const tuned = await page.evaluate(()=>window.todoFixture.previewEffect);
  assert.equal(tuned.duration,5);
  assert.equal(tuned.tuning.text,"休息一下");
  assert.equal(tuned.tuning.density,150);
  assert.equal(tuned.tuning.color,"#64dfff");
  assert.equal(await page.evaluate(()=>window.todoFixture.effectRequests.length),0);
  await button("保存动效").click();
  await button("关闭").click();
  for(const item of ["更多设置","应用设置","提醒","微调"])await button(item).click();
  assert.equal(await tuneText.inputValue(),"休息一下");
  await button("重置参数").click();
  assert.equal(await tuneText.inputValue(),"");
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(async()=>(await import("/src/reminders.ts")).loadEffect()),tuned);
  await pick("大逼斗");
  const sound = page.getByRole("checkbox",{name:"系统提示音"});
  assert.equal(await sound.isChecked(),true);
  await sound.uncheck();
  await button("全屏预览").click();
  assert.equal(await page.evaluate(()=>window.todoFixture.previewEffect.effect),"slap");
  await button("保存动效").click();
  await button("动效已保存").waitFor();
  await button("关闭").click();
  await button("更多设置").click();
  await button("应用设置").click();
  await button("提醒").click();
  assert.equal(await chosen(),"大逼斗");
  assert.equal(await sound.isChecked(),false);
  await sound.check();
  await pick("礼花");
  await button("关闭").click();
  await button("继续编辑").click();
  await button("还原").click();
  await button("AI 生成").click();
  await page.getByText("支持哪些效果？").click();
  await page.getByText(/可组合花瓣/).waitFor();
  await button("预览樱花星光示例（不调用 AI）").click();
  await button("全屏预览").click();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.previewEffect),blossomScene);
  assert.equal(await page.evaluate(()=>window.todoFixture.effectRequests.length),0);
  await button("还原").click();
  await button("关闭").click();
  // Older saved effects still load even though the code editors are gone.
  await page.evaluate(()=>{
    localStorage.removeItem("todo-reminder-library-v1");
    localStorage.setItem("todo-reminder-effect-v1",JSON.stringify({html:"<span>⏰</span>"}));
  });
  for(const name of ["更多设置","应用设置","提醒"])await button(name).click();
  await page.getByText("旧版卡片动效", {exact:true}).waitFor();
  assert.equal(await toggle.isChecked(), true);
  await button("AI 生成").click();
  await page.getByLabel("动效描述").fill("玫瑰色大逼斗");
  const generate = button("生成预览（可能收费）");
  await page.getByText(/请先在「AI 助手」/).waitFor();
  assert.ok(await generate.isDisabled());
  assert.equal(await button("检查发送内容").count(),0);
  await page.evaluate(() => {
    const state = window.todoFixture;
    Object.assign(state.aiConfig, {enabled:true, model:"fixture", provider:"compatible", profileName:"OpenAI", baseUrl:"https://api.openai.com/v1"});
    // Simulate the native check before billing, including a change while editing.
    const api = window.__TAURI_INTERNALS__, original = api.invoke;
    api.invoke = (command, args) => {
      if (command==="generate_reminder_effect" && state.aiConfig.revision !== args.config.revision)
        throw "AI 设置发生变化，请重新确认发送内容";
      return original(command,args);
    };
  });
  await button("重新读取设置").click();
  await page.getByText(/为当前服务商保存 API Key/).waitFor();
  assert.ok(await generate.isDisabled());
  await page.evaluate(() => { window.todoFixture.credential=true; });
  await button("重新读取设置").click();
  const editor = page.getByRole("dialog", {name:"AI 生成全屏动效"});
  await editor.getByText("OpenAI · fixture",{exact:true}).waitFor();
  await editor.getByText("https://api.openai.com/v1/chat/completions",{exact:true}).waitFor();
  await editor.getByText("查看完整系统提示词").click();
  await editor.getByText("仅输出动效配置。").waitFor();
  await editor.getByText("查看完整系统提示词").click();
  assert.equal(await page.evaluate(() => window.todoFixture.effectRequests.length),0);
  await page.evaluate(() => {
    window.todoFixture.aiConfig.revision++;
    window.todoFixture.aiConfig.model="fixture-2";
  });
  await generate.click();
  await editor.getByText(/AI 设置发生变化/).waitFor();
  await editor.getByText("OpenAI · fixture-2",{exact:true}).waitFor();
  assert.equal(await page.getByLabel("动效描述").inputValue(),"玫瑰色大逼斗");
  assert.equal(await page.evaluate(() => window.todoFixture.effectRequests.length),0);
  await button("取消").click();
  for (const [width,height] of [[320,340],[360,460]]) {
    await page.setViewportSize({width,height});
    await button("AI 生成").dblclick({ delay:70 });
    await editor.getByText(/共 1 次请求/).waitFor();
    assert.equal(await editor.getByRole("button",{name:"确认发送"}).count(),0);
    assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
    assert.ok(await generate.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return document.elementFromPoint(rect.x+5,rect.y+rect.height/2)===el;
    }));
    await editor.getByRole("button",{name:"生成预览（可能收费）",disabled:false}).waitFor();
    if (process.env.TODO_SCREENSHOT) await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-effect-dialog-"+width+".png")});
    if (width===320) await button("取消").click();
  }
  assert.equal(await page.evaluate(() => window.todoFixture.effectRequests.length), 0);
  await generate.dblclick({delay:70});
  await page.getByText("玫瑰色 · 3 秒").waitFor();
  assert.equal(await chosen(),"玫瑰色大逼斗");
  const result = page.getByRole("status").filter({hasText:"AI 已生成"});
  await result.waitFor();
  assert.match(await result.innerText(), /大逼斗.*50.*已存入 AI 历史.*尚未启用/s);
  assert.ok(await button("保存动效").isEnabled());
  if (process.env.TODO_SCREENSHOT) await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-effect-result.png")});
  const requests = await page.evaluate(() => window.todoFixture.effectRequests);
  assert.equal(requests.length,1);
  assert.deepEqual(Object.keys(requests[0]).sort(), ["allowRepair","approved","config","prompt","requestId"]);
  assert.equal(requests[0].config.model,"fixture-2");
  assert.equal(requests[0].allowRepair,false);
  assert.equal(requests[0].approved,true);
  assert.equal(requests[0].prompt,"玫瑰色大逼斗");
  await button("还原").click();
  assert.equal(await result.count(), 0);
  await page.getByText("旧版卡片动效", {exact:true}).waitFor();
  await page.setViewportSize({width:320,height:340});
  await page.evaluate(()=>{window.todoFixture.rejectEffect=true;});
  await button("AI 生成").click();
  assert.equal(await page.getByLabel("动效描述").inputValue(),"玫瑰色大逼斗");
  await page.getByLabel("动效描述").fill(blossomPrompt);
  await generate.dblclick({delay:70});
  await page.getByText("模型返回的第 2 层缺少延迟时间").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.effectRequests.length),2);
  assert.ok(await editor.getByRole("alert").evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return document.elementFromPoint(rect.x+8,rect.y+rect.height/2)===el;
  }));
  assert.equal(await page.getByLabel("动效描述").inputValue(),blossomPrompt);
  await button("取消").click();
  assert.equal(await result.count(),0);
  assert.ok(await button("保存动效").isDisabled());
  await button("关闭").click();
  for(const name of ["更多设置","应用设置","提醒","AI 生成"])await button(name).click();
  assert.equal(await page.getByLabel("动效描述").inputValue(),blossomPrompt);
  await button("取消").click();
  await page.getByText("上次生成 · 查看提示词").click();
  await page.getByText("玫瑰色大逼斗",{exact:true}).waitFor();
  await button("修改提示词").click();
  assert.equal(await page.getByLabel("动效描述").inputValue(),"玫瑰色大逼斗");
  await button("取消").click();
  await button("重播上次动效").click();
  await page.getByText("玫瑰色 · 3 秒").waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.effectRequests.length),2);
  assert.equal(await page.evaluate(async()=>(await import("/src/reminders.ts")).loadEffect().html),"<span>⏰</span>");
  await button("还原").click();
  await page.evaluate(()=>{window.todoFixture.rejectEffect=false;});
  for (const same of [false,true]) {
    await button("AI 生成").click();
    await page.getByLabel("动效描述").fill("玫瑰色大逼斗");
    await generate.click();
    await result.waitFor();
    assert.ok(await result.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return document.elementFromPoint(rect.x+5,rect.bottom-2)===el;
    }));
    if (same) {
      assert.match(await result.innerText(), /已用于提醒/);
      assert.ok(await button("保存动效").isDisabled());
      if (process.env.TODO_SCREENSHOT) await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-effect-same.png")});
    } else {
      await button("保存动效").click();
      assert.equal(await result.count(),0);
    }
  }
  await page.setViewportSize({width:360,height:460});
  await page.evaluate(scene=>{window.todoFixture.scene=scene;},blossomScene);
  await button("AI 生成").click();
  await page.getByLabel("动效描述").fill(blossomPrompt);
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-scene-editor.png")});
  const repair=page.getByRole("checkbox",{name:"格式错误时让 AI 自动修正一次"});
  assert.equal(await repair.isChecked(),false);
  await repair.check();
  await page.getByText(/最多 2 次请求/).waitFor();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-repair.png")});
  await generate.click();
  assert.equal(await page.evaluate(()=>window.todoFixture.effectRequests.at(-1).allowRepair),true);
  await page.getByText(/AI 已生成自定义动效.*2 层.*尚未启用/s).waitFor();
  await button("全屏预览").click();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.previewEffect),blossomScene);
  const storedEffect=()=>page.evaluate(async()=>(await import("/src/reminders.ts")).loadEffect());
  assert.equal((await storedEffect()).effect,"slap");
  await button("收藏动效").click();
  const nameField=page.getByLabel("动效名称");
  for (const label of ["樱花星光","风雪夜","星际跃迁","超新星"]) {
    await nameField.fill(label);
    await button("确认收藏").click();
    await page.getByText(/名称已使用/).waitFor();
  }
  await nameField.fill("春日花雨");
  await button("确认收藏").click();
  assert.equal(await chosen(),"春日花雨");
  assert.equal((await storedEffect()).effect,"slap");
  await button("保存动效").click();
  assert.deepEqual(await storedEffect(),blossomScene);
  await button("关闭").click();
  for(const name of ["更多设置","应用设置","提醒"])await button(name).click();
  await page.getByText("自定义全屏 · 3 秒").waitFor();
  await page.getByText("上次生成 · 查看提示词").click();
  await page.getByText(blossomPrompt,{exact:true}).waitFor();
  await button("修改提示词").scrollIntoViewIfNeeded();
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-history.png")});
  await pick("光环");
  await button("还原").click();
  await page.getByText("自定义全屏 · 3 秒").waitFor();
  assert.deepEqual(await storedEffect(),blossomScene);
  assert.equal(await chosen(),"春日花雨");
  await page.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.todoFixture.copied=text;}}});
  });
  await button("分享提示词").click();
  await page.getByText(/已复制提示词/).waitFor();
  assert.equal(await page.evaluate(()=>window.todoFixture.copied),blossomPrompt);
  await button("删除动效").click();
  await page.getByText(/删除后将切换为「光环」/).waitFor();
  await button("取消").click();
  assert.equal(await chosen(),"春日花雨");
  const popup = await context.newPage();
  await popup.setViewportSize({width:320,height:248});
  await popup.emulateMedia({reducedMotion:"reduce"});
  popup.setDefaultTimeout(5000);
  await popup.addInitScript(() => {
    window.isTauri = true;
    const state = window.reminderFixture = { current:null, dismissed:[], plays:[] };
    window.__TAURI_INTERNALS__ = {
      metadata:{currentWindow:{label:"reminder"},currentWebview:{label:"reminder"}},
      transformCallback(handler) { state.notify = handler; return 1; },
      async invoke(cmd,args) {
        if (cmd === "plugin:event|listen") return 1;
        if (cmd === "reminder_current") return structuredClone(state.current);
        if (cmd === "play_due_effect") { state.plays.push(args); return; }
        if (cmd === "reminder_dismiss") {
          state.dismissed.push(args);
          if (args.token === "one") {
            state.current.token = state.current.occurrence = "two";
            state.current.task = {...state.current.task, id:"two", title:"下一条提醒"};
            return;
          }
          if (args.token === "renamed" && args.action === "snooze") {
            state.current.token = state.current.occurrence = "snoozed";
            state.current.fireAt = state.current.now = "2026-12-24 14:25";
            return;
          }
          state.current = null;
          if (args.token === "two") throw "模拟确认回执丢失";
          return;
        }
        throw Error(cmd);
      },
    };
  });
  await popup.goto(base);
  await popup.waitForFunction(() => !!window.reminderFixture.notify);
  const deadline = {id:"one",dueDate:"2026-12-24",dueTime:"14:30"};
  await popup.evaluate(deadline => {
    const state = window.reminderFixture;
    state.current = {task:{...deadline,title:"打开提醒"},token:"one",occurrence:"one",followUp:false,now:"2026-12-24 14:30",fireAt:"2026-12-24 14:30",theme:"dark",surface:"system",material:"liquidGlass"};
    state.notify({});
  },deadline);
  await popup.getByRole("heading",{name:"打开提醒"}).waitFor();
  const background = () => popup.locator(".reminder-window").evaluate(node => getComputedStyle(node).backgroundColor);
  assert.match(await background(), /^rgba/);
  await popup.emulateMedia({ contrast:"more" });
  assert.equal(await background(), "rgb(30, 30, 32)");
  assert.equal(await popup.evaluate(()=>window.reminderFixture.plays.length),0);
  await popup.emulateMedia({reducedMotion:"no-preference"});
  const dismiss = popup.getByRole("button",{name:"知道了"});
  await dismiss.dblclick({ delay:40 });
  await popup.getByRole("heading",{name:"下一条提醒"}).waitFor();
  const firstActions = [{token:"one",action:"dismiss"},{token:"two",action:"dismiss"}];
  assert.deepEqual(await popup.evaluate(() => window.reminderFixture.dismissed),[firstActions[0]]);
  await popup.evaluate(()=>window.reminderFixture.notify({}));
  assert.deepEqual(await popup.evaluate(()=>window.reminderFixture.plays.map(entry=>entry.occurrence)),["two"]);
  assert.deepEqual(await popup.evaluate(()=>JSON.parse(window.reminderFixture.plays[0].spec)),blossomScene);
  for (const [id,title] of [["earlier","插队提醒"],["two","下一条提醒"]]) {
    await popup.evaluate(({id,title})=>{
      const state=window.reminderFixture;
      state.current.token=state.current.occurrence=id;
      state.current.task={...state.current.task,id,title,dueTime:id==="earlier"?"14:29":"14:30"};
      state.notify({});
    },{id,title});
    await popup.getByRole("heading",{name:title}).waitFor();
  }
  assert.deepEqual(await popup.evaluate(()=>window.reminderFixture.plays.map(entry=>entry.occurrence)),["two","earlier"]);
  await dismiss.evaluate(button=>button.blur());
  await popup.evaluate(()=>window.dispatchEvent(new Event("focus")));
  assert.ok(await dismiss.evaluate(button=>document.activeElement===button));
  await popup.keyboard.press("Enter");
  await popup.getByRole("heading").waitFor({state:"detached"});
  assert.deepEqual(await popup.evaluate(() => window.reminderFixture.dismissed),firstActions);

  // Replay an advance alert and its later occurrence on the same task.
  await popup.emulateMedia({contrast:"no-preference"});
  await popup.evaluate(deadline => {
    const state = window.reminderFixture;
    state.current = {task:{...deadline,title:"准备会议"},token:"early",occurrence:"early",followUp:false,
      now:"2026-12-24 14:15",fireAt:"2026-12-24 14:15",theme:"light",surface:"system",material:"mica"};
    state.notify({});
  },deadline);
  const caption = popup.locator(".caption");
  await caption.getByText("今天 14:30 截止").waitFor();
  assert.match(await caption.innerText(), /还有 15 分钟/);
  assert.equal(await popup.locator(".scene").getAttribute("aria-label"),"会议");
  assert.match(await popup.locator(".message p").innerText(),/议程/);
  const snooze = popup.getByRole("button",{name:"10 分钟后再提醒"});
  const complete = popup.getByRole("button",{name:"完成", exact:true});
  for (const button of [dismiss,snooze,complete]) {
    const box = await button.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 248);
    assert.ok(await button.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  // A title change invalidates pending button presses, without replaying the animation.
  await complete.dispatchEvent("pointerdown");
  await popup.evaluate(() => {
    const state = window.reminderFixture;
    state.current.token = "renamed";
    state.current.task.title = "核对会前材料";
    state.notify({});
  });
  await popup.getByRole("heading",{name:"核对会前材料"}).waitFor();
  await complete.dispatchEvent("click", {detail:1});
  assert.deepEqual(await popup.evaluate(() => window.reminderFixture.dismissed),firstActions);
  await snooze.click();
  await popup.getByRole("button",{name:"到期时再提醒"}).waitFor();
  assert.match(await caption.innerText(), /还有 5 分钟/);
  assert.equal(await caption.locator("time").innerText(),"今天 14:30 截止");
  await complete.click();
  await popup.getByRole("heading").waitFor({state:"detached"});
  await popup.evaluate(() => {
    const state = window.reminderFixture;
    state.current = {task:{id:"follow",title:"跟进回复",dueDate:null,dueTime:null},
      token:"follow",occurrence:"follow",followUp:true,now:"2026-12-24 14:40",fireAt:"2026-12-24 14:40",
      theme:"dark",surface:"system",material:"liquidGlass"};
    state.notify({});
  });
  await popup.getByText("今天 14:40 跟进").waitFor();
  assert.equal(await popup.locator(".scene").getAttribute("aria-label"),"跟进");
  assert.match(await caption.innerText(), /跟进提醒/);
  await snooze.click();
  await popup.getByRole("heading").waitFor({state:"detached"});
  assert.deepEqual(await popup.evaluate(() => window.reminderFixture.dismissed),[
    ...firstActions, {token:"renamed",action:"snooze"}, {token:"snoozed",action:"complete"}, {token:"follow",action:"snooze"}
  ]);
  assert.deepEqual(await popup.evaluate(()=>window.reminderFixture.plays.map(entry=>entry.occurrence)),["two","earlier","early","snoozed","follow"]);
  // Holding Space on one card must not complete its replacement on keyup.
  await popup.emulateMedia({reducedMotion:"reduce"});
  const replaceCard = id => popup.evaluate(id => {
    const state = window.reminderFixture;
    state.current = {task:{id,title:id,dueDate:"2026-12-24",dueTime:"15:00"},token:id,occurrence:id,
      followUp:false,now:"2026-12-24 15:00",fireAt:"2026-12-24 15:00",
      theme:"dark",surface:"system",material:"liquidGlass"};
    state.notify({});
  },id);
  await replaceCard("原待办");
  await popup.getByRole("heading",{name:"原待办"}).waitFor();
  const beforeSpace = await popup.evaluate(() => window.reminderFixture.dismissed);
  await complete.focus();
  await popup.keyboard.down("Space");
  await replaceCard("临时插入的待办");
  await popup.getByRole("heading",{name:"临时插入的待办"}).waitFor();
  await popup.keyboard.up("Space");
  assert.deepEqual(await popup.evaluate(() => window.reminderFixture.dismissed),beforeSpace);
  await complete.press("Space");
  await popup.getByRole("heading").waitFor({state:"detached"});
  assert.deepEqual(await popup.evaluate(() => window.reminderFixture.dismissed),[
    ...beforeSpace, {token:"临时插入的待办",action:"complete"}
  ]);
  await popup.close();
  await page.bringToFront();
  await page.evaluate(()=>{window.todoFixture.scene=null;});
  await button("AI 生成").click();
  await page.getByLabel("动效描述").fill("第二份效果");
  assert.equal(await repair.isChecked(),false);
  await generate.click();
  await result.waitFor();
  await button("收藏动效").click();
  await nameField.fill("春日花雨");
  await button("确认收藏").click();
  await page.getByText(/名称已使用/).waitFor();
  await nameField.fill("玫瑰色手掌");
  await button("确认收藏").click();
  await openGroup("收藏");
  assert.equal(await choices.count(),2);
  await button("关闭动效库").click();
  await button("还原").click();
  await page.reload(); await settled(page);
  for(const label of ["更多设置","应用设置","提醒"])await button(label).click();
  assert.equal(await chosen(),"春日花雨");
  await openGroup("收藏");
  assert.equal(await choices.count(),2);
  await button("关闭动效库").click();
  await page.emulateMedia({colorScheme:"light"});
  await openGroup("AI 历史");
  assert.deepEqual(await choices.evaluateAll(rows=>rows.map(row=>row.title)),["第二份效果",blossomPrompt,"玫瑰色大逼斗"]);
  assert.ok(await gallery.evaluate(el=>el.scrollWidth<=el.clientWidth));
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-generations.png")});
  await gallery.getByRole("button",{name:"玫瑰色大逼斗",exact:true}).click();
  await button("全屏预览").click();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.previewEffect),{effect:"slap",palette:"rose",duration:3,count:50});
  assert.deepEqual(await storedEffect(),blossomScene);
  await button("删除历史记录").click();
  await button("确认删除").click();
  assert.deepEqual(await storedEffect(),blossomScene);
  await openGroup("AI 历史");
  assert.equal(await choices.count(),2);
  await button("关闭动效库").click();
  await page.emulateMedia({colorScheme:"dark"});
  await pick("玫瑰色手掌","收藏");
  await page.getByText("玫瑰色 · 3 秒").waitFor();
  assert.deepEqual(await storedEffect(),blossomScene);
  await page.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:undefined});
  });
  await button("分享提示词").click();
  await page.getByText(/请展开提示词手动复制/).waitFor();
  await page.getByText("上次生成 · 查看提示词").click();
  await page.getByText("第二份效果",{exact:true}).waitFor();
  await page.getByText("上次生成 · 查看提示词").click();
  await button("删除动效").click();
  await button("确认删除").click();
  assert.equal(await chosen(),"春日花雨");
  assert.deepEqual(await storedEffect(),blossomScene);
  if(process.env.TODO_SCREENSHOT)await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-library.png")});
  await button("删除动效").click();
  await page.evaluate(()=>{
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if(key === "todo-reminder-library-v1") throw new DOMException("full","QuotaExceededError");
      setItem.call(this,key,value);
    };
    window.restoreStorage = () => { Storage.prototype.setItem = setItem; };
  });
  await button("确认删除").click();
  await page.getByText(/动效库未能保存/).waitFor();
  assert.deepEqual(await storedEffect(),blossomScene);
  await page.evaluate(()=>window.restoreStorage());
  await button("确认删除").click();
  assert.equal(await chosen(),"光环");
  assert.deepEqual(await storedEffect(),{effect:"ring",palette:"silver",duration:2,count:24});
  assert.equal(await button("删除动效").count(),0);
  assert.equal(await page.evaluate(()=>window.todoFixture.effectRequests.length),0);
  // Simulate an upgrade with an older active AI result and a newer generation
  // made from the same prompt. Both must survive switching the active preset.
  await button("关闭").click();
  const original = {prompt:"蓝色花雨",effect:blossomScene};
  const variant = {prompt:original.prompt,effect:{...blossomScene,duration:4}};
  await page.evaluate(({original,variant})=>{
    localStorage.removeItem("todo-reminder-generations-v2");
    localStorage.setItem("todo-reminder-generation-v1",JSON.stringify(variant));
    localStorage.setItem("todo-reminder-library-v1",JSON.stringify({active:original,favorites:[]}));
  },{original,variant});
  for(const label of ["更多设置","应用设置","提醒"])await button(label).click();
  await pick("光环");
  await button("保存动效").click();
  await button("关闭").click();
  const history = () => page.evaluate(async()=> (await import("/src/reminders.ts")).readGenerations());
  assert.deepEqual(await history(),[variant,original]);
  await page.evaluate(async original=>{
    const {rememberGeneration}=await import("/src/reminders.ts");
    for(let i=0;i<8;i++) rememberGeneration({...original,prompt:"流星".repeat(990)+i});
  },original);
  await page.setViewportSize({width:320,height:340});
  for(const label of ["更多设置","应用设置","提醒"])await button(label).click();
  await openGroup("AI 历史");
  assert.equal(await choices.count(),8);
  assert.ok(await gallery.evaluate(el=>el.scrollWidth<=el.clientWidth && el.clientHeight<=innerHeight));
  await button("下一页").click();
  assert.equal(await choices.count(),2);
  await choices.last().click();
  await button("全屏预览").click();
  assert.deepEqual(await page.evaluate(()=>window.todoFixture.previewEffect),original.effect);
  assert.equal((await storedEffect()).effect,"ring");
  await button("还原").click();
  const before = await history();
  await page.evaluate(()=>{
    const setItem=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key==="todo-reminder-generations-v2")throw new DOMException("full","QuotaExceededError");
      setItem.call(this,key,value);
    };
    window.todoFixture.credential=true;
    Object.assign(window.todoFixture.aiConfig,{enabled:true,model:"fixture"});
  });
  await button("AI 生成").click();
  await page.getByLabel("动效描述").fill("生成但空间不足");
  await generate.click();
  await page.getByText(/未写入 AI 历史/).waitFor();
  assert.deepEqual(await history(),before);
  assert.equal((await storedEffect()).effect,"ring");
  assert.ok(await button("收藏动效").isEnabled());
  await context.close();
  console.log("PASS: reminder library persistence, prompt sharing, deletion recovery, AI repair approval and due playback.");
}

async function testSceneProtocol(page) {
  const dust = {shape:"dust",motion:"implode",color:"#86CFFF",count:90,size:1,x:50,y:50,spread:100,delay:0,life:1.2};
  const scene = (...layers) => ({effect:"scene", duration:3, layers});
  const ring = {...dust, shape:"ring", motion:"shockwave", count:1};
  const valid = [
    blossomScene, scene(dust), scene(ring),
    {...scene({...ring, life:1}), duration:1}, {...scene({...dust, life:5}), duration:5},
    scene({...dust, motion:"warp"}, {...dust, motion:"vortex"}, blossomScene.layers[0]),
    scene({...dust, delay:2.5, life:0.5}), scene({...dust, delay:2.5, life:0.5000000005}),
    scene({...dust, count:100}, ...Array(7).fill({...ring, count:20})),
  ];
  const parsed = await page.evaluate(async specs => {
    const {parseEffect} = await import("/src/reminderEffect.ts");
    return specs.map(parseEffect);
  }, valid);
  assert.deepEqual(parsed, valid);

  const spec = {effect:"ring",palette:"silver",duration:2,count:40};
  const invalid = [
    {...spec,count:101}, {...spec,effect:"unknown"}, {...spec,duration:0}, {...spec,extra:true},
    ...["<script>throw Error()</script>","<span onclick='x()'>x</span>",'<span style="background:url(x)">x</span>'].map(html=>({html})),
    scene(), scene(...Array(9).fill(ring)), scene(dust, dust, {...dust, count:61}),
    {...scene(dust), duration:5.1}, {...scene({...ring, life:0.5}), duration:0.9},
    ...[4, 0.4999999999, null, "1.2", NaN, Infinity].map(life => scene({...dust, life})),
    ...[{delay:2.5, life:0.500000002}, {motion:"shockwave"}, {count:0}, {count:101},
      {script:"alert()"}, {color:"url(x)"}].map(change => scene({...dust, ...change})),
    scene({...blossomScene.layers[0], delay:3}),
    ...[null,[],{},...[{density:151},{size:49},{glow:151},{dim:71},{text:"x".repeat(13)},
      {color:"url(x)"},{text:"\u0000"},{text:"\ud800"},{script:"alert()"}].map(change=>
        ({density:100,size:100,glow:80,dim:35,color:"",text:"",...change}))]
      .flatMap(tuning=>[{...spec,tuning},{...blossomScene,tuning}]),
  ];
  const accepted = await page.evaluate(async specs => {
    const {parseEffect} = await import("/src/reminderEffect.ts");
    return specs.filter(item => {
      try { parseEffect(item); return true; } catch { return false; }
    });
  }, invalid);
  assert.deepEqual(accepted, [], "invalid saved effects accepted");
}

async function testSceneFrames(page) {
  await page.evaluate(async legacy => {
    const {parseEffect} = await import("/src/reminderEffect.ts");
    const {sceneFrames} = await import("/src/sceneEffects.ts");
    const canvas = document.createElement("canvas");
    const {width, height} = canvas;
    const ctx = canvas.getContext("2d", {willReadFrequently:true});
    const blank = canvas.toDataURL();
    function frames(layers) {
      const animation = sceneFrames(parseEffect({...legacy, layers}));
      return time => {
        ctx.clearRect(0, 0, width, height);
        ctx.save();
        ctx.translate(width / 2, height / 2);
        animation.draw(ctx, time, false, width, height);
        ctx.restore();
        return canvas.toDataURL();
      };
    }

    const dust = {...legacy.layers[1], shape:"dust", motion:"implode", life:1.2};
    const draw = frames([dust]);
    if (draw(0.25) !== blank) throw Error("layer visible before delay");
    const active = draw(1.35);
    if (active === blank) throw Error("dust missing during its life");
    if (draw(1.9) !== blank) throw Error("layer still visible after delay + life");
    if (draw(1.35) !== active || frames([dust])(1.35) !== active) throw Error("scene replay changed");

    const old = frames(legacy.layers);
    const explicit = frames(legacy.layers.map(layer => ({...layer, life:legacy.duration - layer.delay})));
    const mixed = frames([...legacy.layers, dust]);
    const late = old(2.4);
    if (late === blank || explicit(2.4) !== late) throw Error("legacy layer lifetime changed");
    if (mixed(1) === old(1) || mixed(2.4) !== late) throw Error("layer lifetimes are not independent");
    for (const motion of ["vortex", "warp", "implode"]) {
      const frame = frames([{...dust, motion}]);
      const first = frame(0.8);
      const second = frame(1.1);
      if (first === blank || second === blank || first === second) throw Error("missing motion: " + motion);
    }

    // Compare the two sides of the ring on its horizontal centerline.
    function diameter(time, spread, size) {
      const ring = {...dust, shape:"ring", motion:"shockwave", count:1, spread, size};
      frames([ring])(time);
      const row = ctx.getImageData(0, height / 2, width, 1).data;
      const alpha = row.filter((_, i) => i % 4 === 3);
      const left = alpha.findIndex(a => a > 0);
      const right = alpha.findLastIndex(a => a > 0);
      const span = right - left;
      if (left < 0 || span <= 0 || Math.abs(left + right + 1 - width) > span * 0.15)
        throw Error("single shockwave is missing or off center");
      return span;
    }
    const initial = diameter(0.6, 40, 8);
    const expanded = diameter(1.2, 40, 8);
    if (initial >= expanded || expanded >= diameter(1.2, 80, 8)) throw Error("shockwave spread ignored");
    if (initial >= diameter(0.6, 40, 24)) throw Error("shockwave size ignored");
  }, blossomScene);
}

async function testFullscreenEffects() {
  const page = await browser.newPage({viewport:{width:960,height:540}});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.isTauri = true;
    const state = window.screenFixture = { current:null, cues:[], finished:[] };
    window.__TAURI_INTERNALS__ = {
      metadata:{currentWindow:{label:"effect"},currentWebview:{label:"effect"}},
      transformCallback(handler) { state.notify = handler; return 1; },
      async invoke(cmd,args) {
        if (cmd === "plugin:event|listen") return 1;
        if (cmd === "effect_current") return structuredClone(state.current);
        if (cmd === "effect_cue") return state.cues.push(args);
        if (cmd === "effect_finished") return state.finished.push(args.id);
        throw Error(cmd);
      },
    };
  });
  await page.goto(base);
  await page.waitForFunction(() => !!window.screenFixture.notify);
  await testSceneProtocol(page);
  await testSceneFrames(page);
  const start = (id,effect) => page.evaluate(({id,effect}) => {
    const fixture = window.screenFixture;
    fixture.current = {id, spec:{effect,duration:1,palette:"gold",count:56}};
    fixture.notify({});
  },{id,effect});
  const done = id => page.waitForFunction(id=>window.screenFixture.finished.includes(id),id);
  for (const [id,effect] of ["slap","bomb","confetti","ring"].entries()) {
    await start(id,effect);
    const canvas = page.locator(".screen-effect .reminder-effect");
    await canvas.waitFor();
    assert.deepEqual(await canvas.boundingBox(),{x:0,y:0,...page.viewportSize()});
    if (id===0) {
      await page.waitForFunction(()=>window.screenFixture.cues.length>0);
      await page.setViewportSize({width:540,height:960});
      await page.evaluate(()=>window.screenFixture.notify({}));
    }
    await done(id);
    await canvas.waitFor({state:"detached"});
  }
  assert.deepEqual(await page.evaluate(()=>window.screenFixture.cues),[
    {id:0,cue:"wind"},{id:0,cue:"hit"},{id:1,cue:"hit"},{id:2,cue:"hit"},{id:3,cue:"hit"},
  ]);
  await page.evaluate(()=>localStorage.setItem("todo-reminder-muted-v1","yes"));
  await start(4,"slap");
  await done(4);
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.evaluate(()=>localStorage.clear());
  await start(5,"slap");
  await done(5);
  assert.equal(await page.evaluate(()=>window.screenFixture.cues.length),5);
  assert.deepEqual(await page.evaluate(()=>window.screenFixture.finished),[0,1,2,3,4,5]);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.setViewportSize({width:960,height:540});
  await page.evaluate(spec=>{
    window.screenFixture.current={id:6,spec};
    window.screenFixture.notify({});
  },blossomScene);
  const sceneCanvas=page.locator(".screen-effect .reminder-effect");
  await sceneCanvas.waitFor();
  const pixels=()=>sceneCanvas.evaluate(canvas=>canvas.toDataURL());
  const initial=await pixels();
  await page.waitForFunction(first=>document.querySelector(".screen-effect .reminder-effect")?.toDataURL()!==first,initial);
  if(process.env.TODO_SCREENSHOT){
    await sleep(900);
    await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-scene-screen.png")});
  }
  await done(6);
  await sceneCanvas.waitFor({state:"detached"});
  assert.deepEqual(await page.evaluate(()=>window.screenFixture.cues.filter(c=>c.id===6)),[{id:6,cue:"hit"}]);
  // Simulate a machine without WebGL2, retaining Canvas text and the finish signal.
  await page.evaluate(async()=>{
    const {defaultTuning}=await import("/src/reminderEffect.ts");
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(kind,...args){return kind==="webgl2"?null:get.call(this,kind,...args);};
    window.screenFixture.current={id:7,spec:{effect:"ring",palette:"gold",duration:2,count:40,
      tuning:{...defaultTuning,text:"休息一下",color:"#65daff"}}};
    window.screenFixture.notify({});
  });
  await sceneCanvas.waitFor();
  await page.waitForFunction(()=>document.querySelector(".screen-effect .reminder-effect")?.style.filter.includes("drop-shadow"));
  if(process.env.TODO_SCREENSHOT){
    await sleep(860);
    await page.screenshot({path:process.env.TODO_SCREENSHOT.replace(".png","-letters.png")});
  }
  await done(7);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS: fullscreen canvas, all four effects, resize, ordered single cues, mute and reduced motion.");
}

async function run() {
  await ready();
  browser = await chromium.launch({ headless: true, ignoreDefaultArgs:["--hide-scrollbars"], ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
  await testFullscreenEffects();
  await testWindowDragging();
  await testFullListScrollbar();
  await testCompactScrollbar();
  await testLegacyEffectRecovery();
  await testReminders();
  await testKeyBeforeModel();
  await testCombinedAiSettings();
  await testProviderDrafts();
  await testNarrowList();
  await testSelectPlacement();
  await testPolishedSurfaces();
  await testAppearanceLayout();
  await testQuickEntryRefresh();
  await testStaleRowActions();
  await testEditCheckbox();
  await testRealWindowFeedback();
  await testDeadlines();
  await testShortcutRecorder();
  await testSettingsRecovery();
  await testSettingsAndAi();
  await testSmartRecognition();
  await testClearCompleted();
  await testIdleCollapse();
  await testTrayAndWindowKeys();
  await testFloatingPreferences();
  await testWindowModes();
  await testLongTitles();
  await testUpdater();
  const page = await browser.newPage({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai" });
  await page.addInitScript(installDesktopFixture, []);
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await page.goto(base);
  await settled(page);
  await page.locator(".todo[data-material='liquidGlass']").waitFor();
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "不透明内容", exact: true }).click();
  await page.locator(".todo[data-material='opaque']").waitFor();
  assert.equal(await page.locator(".todo").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(250, 250, 251)");
  await page.reload();
  await settled(page);
  await page.locator(".todo[data-material='opaque']").waitFor();
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", { name: "使用系统材质", exact: true }).click();
  await page.locator(".todo[data-material='liquidGlass']").waitFor();
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length), 0);
  const input = page.getByRole("textbox", { name: "添加待办", exact: true });
  await input.fill("中文输入");
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", { key: "Enter", bubbles: true, isComposing: true, keyCode: 229 });
  await input.dispatchEvent("compositionend");
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length), 0);
  await input.press("Enter");
  await settled(page);
  await add(page, "第二条");
  await add(page, "第三条");
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 3);
  await page.getByRole("button", { name: "修改：第二条", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "修改任务标题" });
  await editor.fill("改好的标题");
  await editor.press("Enter");
  await settled(page);
  await page.getByRole("button", { name: "修改：改好的标题", exact: true }).click();
  await editor.fill("不保存");
  await editor.press("Escape");
  assert.equal(await page.getByRole("button", { name: "修改：改好的标题", exact: true }).count(), 1);
  const beforeCancel = await page.evaluate(() => window.todoFixture.calls.length);
  await page.getByRole("button", { name: "调整日期 中文输入：今天", exact: true }).click();
  await page.getByRole("button", { name: "输入日期", exact: true }).click();
  await page.getByLabel("指定日期").fill("2026-12-21");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.evaluate(() => window.todoFixture.calls.length), beforeCancel);
  await page.getByRole("button", { name: "调整日期 中文输入：今天", exact: true }).click();
  await page.getByRole("button", { name: "输入日期", exact: true }).click();
  await page.getByLabel("指定日期").fill("2026-12-21");
  await page.getByRole("button", { name: "确定", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "今天 3", exact: true }).click();
  assert.match(await page.locator(".task-list .task-row").first().innerText(), /逾期 1 天/);
  await page.getByRole("button", { name: "调整日期 第三条：今天", exact: true }).click();
  await page.getByRole("button", { name: "明天", exact: true }).click();
  await settled(page);
  await page.getByText("已移至明天", { exact: true }).waitFor();
  await page.getByRole("button", { name: "今天 2", exact: true }).waitFor();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "今天 3", exact: true }).waitFor();
  await page.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await page.getByRole("checkbox", { name: "完成：改好的标题", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByRole("checkbox", { name: "完成：改好的标题", exact: true }).isChecked(), false);
  await page.getByRole("button", { name: "重试保存" }).click();
  await settled(page);
  await page.getByRole("button", { name: "已完成 1", exact: true }).click();
  await page.getByRole("checkbox", { name: "恢复：改好的标题", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "任务操作：改好的标题", exact: true }).click();
  const deleteRow = page.locator(".task-row").filter({hasText:"改好的标题"});
  const menuRowHeight = await deleteRow.evaluate(node=>node.getBoundingClientRect().height);
  await page.getByRole("button", { name: "删除任务…", exact: true }).click();
  assert.equal(await deleteRow.evaluate(node=>node.getBoundingClientRect().height),menuRowHeight);
  const beforeDelete = await page.evaluate(()=>window.todoFixture.calls.length);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),beforeDelete);
  await page.getByRole("button",{name:"任务操作：改好的标题",exact:true}).click();
  await page.getByRole("button",{name:"删除任务…",exact:true}).click();
  await page.getByRole("button",{name:"确认删除",exact:true}).click();
  await settled(page);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 3);
  await page.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await input.fill("重试不可重复");
  await input.press("Enter");
  await page.getByRole("alert").waitFor();
  assert.equal(await input.inputValue(), "重试不可重复");
  await page.getByRole("button", { name: "重试保存" }).click();
  await settled(page);
  const retryEvidence = await page.evaluate(() => ({ count: window.todoFixture.tasks.filter(task => task.title === "重试不可重复").length, ids: window.todoFixture.calls.slice(-2).map(call => call.operationId) }));
  assert.equal(retryEvidence.count, 1);
  assert.equal(retryEvidence.ids[0], retryEvidence.ids[1]);
  await page.getByRole("button", { name: "置顶", exact: true }).click();
  await page.getByRole("button", { name: "已置顶", exact: true }).waitFor();
  await page.evaluate(() => { window.todoFixture.rejectBackup = true; });
  await page.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("button", {name:"备份与恢复"}).click();
  await page.getByRole("button", { name: "从文件恢复" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 4);
  await page.getByRole("alert").getByRole("button",{name:"关闭",exact:true}).click();
  await page.evaluate(() => {
    window.todoFixture.rejectBackup = false;
    window.todoFixture.nextBackup = { version: 1, tasks: [{ id: "restore-id", title: "非常长的待办标题".repeat(10), dueDate: "2026-12-22", completed: false, createdOrder: 42 }] };
  });
  await page.getByRole("button", { name: "从文件恢复" }).click();
  await page.getByText("恢复 1 条任务？", { exact: true }).waitFor();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.evaluate(() => window.todoFixture.tasks.length), 4);
  await page.getByRole("button", { name: "从文件恢复" }).click();
  await page.getByRole("button", { name: "确认替换", exact: true }).click();
  await page.getByText("已恢复，原清单已存入本机快照").waitFor();
  await page.getByRole("region",{name:"应用设置"}).getByRole("button",{name:"关闭",exact:true}).click();
  await settled(page);
  await page.setViewportSize({ width: 320, height: 460 });
  const layout = await page.locator(".task-row").evaluate((row) => {
    const title = row.querySelector(".task-title").getBoundingClientRect();
    const date = row.querySelector(".date-button").getBoundingClientRect();
    const check = row.querySelector(".task-check").getBoundingClientRect();
    const menu = row.querySelector(".more-row").getBoundingClientRect();
    return { titleHeight: title.height, titleRight: title.right, titleBottom: title.bottom,
      dateLeft: date.left, dateTop: date.top, dateRight: date.right, checkRight: check.right,
      titleLeft: title.left, menuLeft: menu.left, rowRight: row.getBoundingClientRect().right };
  });
  assert.ok(layout.titleHeight > 40 && layout.titleRight <= layout.menuLeft &&
    layout.titleBottom <= layout.dateTop && Math.abs(layout.titleLeft - layout.dateLeft) < 1 &&
    layout.dateRight <= layout.rowRight && layout.checkRight <= layout.titleLeft, JSON.stringify(layout));
  await page.clock.setFixedTime(new Date("2026-12-23T04:00:00Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("逾期 1 天", { exact: true }).waitFor();
  if (process.env.TODO_SCREENSHOT) await page.screenshot({ path: process.env.TODO_SCREENSHOT });
  await page.close();
  const midnightPage = await browser.newPage({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai" });
  await midnightPage.addInitScript(installDesktopFixture, []);
  await midnightPage.clock.setFixedTime(new Date("2026-12-22T15:59:00Z"));
  await midnightPage.goto(base);
  await settled(midnightPage);
  await add(midnightPage, "跨日旧任务");
  await midnightPage.getByRole("button", { name: "修改：跨日旧任务", exact: true }).click();
  await midnightPage.getByRole("textbox", { name: "修改任务标题" }).fill("失焦保存");
  await midnightPage.getByRole("heading", { name: "待办清单" }).click();
  await settled(midnightPage);
  await midnightPage.getByRole("button", { name: "修改：失焦保存", exact: true }).waitFor();
  await midnightPage.evaluate(() => { window.todoFixture.failAfterCommit = true; });
  await midnightPage.getByRole("button", { name: "修改：失焦保存", exact: true }).click();
  await midnightPage.getByRole("textbox", { name: "修改任务标题" }).fill("等待重试的改名");
  await midnightPage.getByRole("textbox", { name: "修改任务标题" }).press("Enter");
  await midnightPage.getByRole("alert").waitFor();
  await midnightPage.clock.setFixedTime(new Date("2026-12-22T16:01:00Z"));
  await midnightPage.evaluate(() => window.dispatchEvent(new Event("focus")));
  await midnightPage.getByRole("button", { name: "重试保存" }).click();
  await settled(midnightPage);
  await add(midnightPage, "跨日新任务");
  assert.equal(await midnightPage.evaluate(() => window.todoFixture.tasks.find(task => task.title === "跨日新任务").dueDate), "2026-12-23");
  await midnightPage.close();
  const countsPage = await browser.newPage({ viewport: { width: 360, height: 460 }, timezoneId: "Asia/Shanghai", colorScheme: "light" });
  const titles = ["确认周五会议", "整理电子资料", "阅读新文章", "提交差旅报销", "下班取快递", "计划周末活动", "挑选书架", "整理项目文件", "更新采购清单", "练习外语"];
  const ten = ["2026-12-22", null, "2026-12-25", "2026-12-21", "2026-12-22", "2026-12-25", null, "2026-12-23", "2026-12-25", null]
    .map((dueDate, index) => ({ id: `seed-${index}`, title: titles[index], dueDate, completed: false, createdOrder: index + 1 }));
  const finished = {id:"finished",title:"已处理的事项",dueDate:"2026-12-22",completed:true,createdOrder:11};
  await countsPage.addInitScript(installDesktopFixture, [...ten,finished]);
  await countsPage.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await countsPage.goto(base);
  await settled(countsPage);
  await countsPage.getByRole("button", { name: "全部 10", exact: true }).waitFor();
  await countsPage.getByRole("button", { name: "今天 3", exact: true }).waitFor();
  assert.deepEqual(await countsPage.locator(".task-row").evaluateAll((rows) => rows.map((row) => row.dataset.taskId)), ["seed-3", "seed-0", "seed-4", "seed-7", "seed-2", "seed-5", "seed-8", "seed-1", "seed-6", "seed-9"]);
  await countsPage.getByRole("button", { name: "今天 3", exact: true }).click();
  assert.deepEqual(await countsPage.locator(".task-row").evaluateAll((rows) => rows.map((row) => row.dataset.taskId)), ["seed-3", "seed-0", "seed-4"]);
  const lightContrast = await contrastCheck(countsPage, 0);
  assert.ok(Object.values(lightContrast.text).every(value => value >= 4.5) && lightContrast.checkbox >= 3, JSON.stringify(lightContrast));
  if (process.env.TODO_SCREENSHOT) await countsPage.screenshot({ path: process.env.TODO_SCREENSHOT.replace(".png", "-counts.png") });
  await countsPage.emulateMedia({ contrast: "more" });
  assert.equal(await countsPage.locator(".todo").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(250, 250, 251)");
  await countsPage.close();

  const dark = await browser.newPage({ viewport: { width: 320, height: 460 }, timezoneId: "Asia/Shanghai", colorScheme: "dark" });
  const longTasks = ten.map(task => task.id === "seed-0" ? { ...task, title: "确认周五会议时间并整理需要提前准备的材料" } : task);
  await dark.addInitScript(installDesktopFixture, { tasks: [...longTasks,finished], material: "liquidGlass" });
  await dark.clock.setFixedTime(new Date("2026-12-22T04:00:00Z"));
  await dark.goto(base);
  await settled(dark);
  await dark.getByRole("button", { name: "今天 3", exact: true }).click();
  const darkContrast = await contrastCheck(dark, 255);
  assert.ok(Object.values(darkContrast.text).every(value => value >= 4.5) && darkContrast.checkbox >= 3, JSON.stringify(darkContrast));
  await dark.getByRole("button", { name: "修改：确认周五会议时间并整理需要提前准备的材料", exact: true }).waitFor();
  assert.ok(await dark.locator(".task-row").nth(1).evaluate(row => {
    const title = row.querySelector(".task-title").getBoundingClientRect();
    const date = row.querySelector(".date-button").getBoundingClientRect();
    const check = row.querySelector(".task-check").getBoundingClientRect();
    return title.height > 40 && check.right <= title.left && title.bottom <= date.top && Math.abs(title.left - date.left) < 1;
  }));
  if (process.env.TODO_SCREENSHOT) await dark.screenshot({ path: process.env.TODO_SCREENSHOT.replace(".png", "-dark.png") });
  await dark.emulateMedia({ contrast: "more" });
  assert.equal(await dark.locator(".todo").evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(30, 30, 32)");
  await dark.emulateMedia({ forcedColors: "active" });
  assert.equal(await dark.locator(".task-check").first().evaluate(node => getComputedStyle(node).appearance), "auto");
  await dark.close();

  for (const colorScheme of ["light","dark"]) for (const material of ["opaque", "unknown", "mica", "vibrancy"]) {
    const fallback = await browser.newPage({ viewport: { width: 360, height: 460 }, colorScheme });
    await fallback.addInitScript(installDesktopFixture, { tasks: [], material });
    await fallback.goto(base);
    await settled(fallback);
    const expected = material === "unknown" ? "opaque" : material;
    await fallback.locator(`.todo[data-material='${expected}']`).waitFor();
    if (expected === "opaque") {
      const actual=await fallback.locator(".todo").evaluate(node=>({background:getComputedStyle(node).backgroundColor,opacity:getComputedStyle(node).opacity}));
      assert.deepEqual(actual,{background:colorScheme==="dark"?"rgb(30, 30, 32)":"rgb(250, 250, 251)",opacity:"1"});
    }
    if (material === "unknown") {
      await fallback.evaluate(() => {
        window.todoFixture.material = "liquidGlass";
        window.dispatchEvent(new Event("focus"));
      });
      await fallback.locator(".todo[data-material='liquidGlass']").waitFor();
    }
    await fallback.close();
  }
  console.log("Material contract, opaque preference and high-contrast fallback PASS; light/dark visible text contrast ≥ 4.5 and checkbox border ≥ 3 over worst-case canvases.");
  console.log("PASS: Chromium 360/320px, IME, rename/cancel, dates, views, counts, completion/restoration, deletion/undo, lost receipt retry, pin IPC, backup validation & confirmation, wrap, rollover.");
}

try { await run(); } finally { await browser?.close(); server.kill(); }
