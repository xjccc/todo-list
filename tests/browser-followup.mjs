import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { installDesktopFixture } from "./desktop-fixture.mjs";

// Exercise the real main window and execution center. All data, including
// Chrome excerpts and model replies, stays inside this isolated IPC fixture.
function installFollowup(platform) {
  Object.defineProperty(navigator, "platform", {value: platform});
  const fixture = window.followupFixture = { calls: [], reference: null, suggestion: null };
  window.todoFixture.credential = true;
  Object.assign(window.todoFixture.aiConfig, {
    enabled: true, profileName: "模拟模型", model: "isolated", baseUrl: "https://model.example.org",
  });
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  api.invoke = async (cmd, args) => {
    switch (cmd) {
      case "read_smart_prefs": return {ready:true,profileRevision:0,autoSend:true};
      case "automation_plugins": return {desktop:true,session:false,feishu:false};
      case "automation_list": return {
        rules:[{id:"read", name:"网页读取", taskId:"local", enabled:true, backgroundOnly:true,
          trigger:"manual", offsetMinutes:0, workitemId:"", requireStatus:"",
          steps:[{kind:"browser", field:"read", confirm:true, text:"", target:"", app:"", url:"https://example.org"}]}],
        runs:[{id:1,groupId:1,ruleId:"read",name:"网页读取",taskId:"local",stepIndex:0,
          scheduledAt:"2027-01-02 10:00",status:"succeeded",detail:"读取网页",output:"会议资料\n仅供本机核对"}],
        links:[],
      };
      case "automation_results":
      case "automation_pending": return invoke(cmd, args);
    }
    if (/^(browser_|automation_|main_yunxiao_|quick_yunxiao_)/.test(cmd)
      || ["read_ai_settings", "mutate_tasks", "recognize_entry"].includes(cmd))
      fixture.calls.push(JSON.parse(JSON.stringify({cmd,args})));
    if (cmd === "browser_reference_take") {
      const data = fixture.reference;
      fixture.reference = null;
      return data;
    }
    if (cmd === "browser_suggest") return structuredClone(fixture.suggestion);
    return invoke(cmd, args);
  };
}

const server = await createServer({cacheDir:"node_modules/.vite-browser-followup",
  server:{host:"127.0.0.1", port:0, strictPort:false, hmr:false}, logLevel:"error"});
let browser;
async function exercise(platform, width, height, colorScheme) {
  const page = await browser.newPage({viewport:{width,height}, colorScheme});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(6500);
  await page.clock.install();
  const material = platform === "MacIntel" ? "liquidGlass" : "mica";
  await page.addInitScript({content:`
    (${installDesktopFixture.toString()})({tasks:[{id:"local",title:"原待办",completed:false,
      dueDate:null,dueTime:null,createdOrder:1}], material:"${material}"});
    (${installFollowup.toString()})("${platform}");
  `});
  const modal = page.locator("dialog.actions-center");
  const input = page.locator(".new-task > input");
  const button = (name, root = page) => root.getByRole("button",{name,exact:true});
  const calls = () => page.evaluate(() => window.followupFixture.calls);
  const commands = async () => (await calls()).map(item=>item.cmd);
  const data = value => page.evaluate(value => Object.assign(window.followupFixture,value), value);
  const unlock = () => page.clock.fastForward(800);
  const open = async title => {
    await button("更多设置").click();
    await button("执行中心").click();
    const panel = modal.locator("details").filter({has:page.locator("summary").getByText(title,{exact:true})});
    await modal.getByText(title,{exact:true}).click();
    await unlock();
    return panel;
  };
  const fits = async panel => {
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth
      && node.closest("dialog").getBoundingClientRect().bottom <= innerHeight));
  };
  try {
    await page.goto(server.resolvedUrls.local[0]);
    const original = "未完成的输入";
    await input.fill(original);
    const reference = await open("取用 Chrome 引用");
    const take = button("取用最近引用", reference);
    assert.deepEqual(await commands(), []);
    await data({reference:{origin:"https://example.org",text:"字".repeat(4001)}});
    await take.click();
    await reference.getByText(/暂时无法取用/).waitFor();
    const title = "/浏览器 https://example.org 明天 9 点读取网页";
    const excerpt = title + "\n第二行不应创建待办";
    await data({reference:{origin:"https://example.org",text:excerpt}});
    await take.evaluate(el => {el.click(); el.click();});
    await reference.getByText(/https:\/\/example.org/).waitFor();
    assert.equal(await reference.getByLabel(/网页资料/).inputValue(), excerpt);
    assert.equal(await take.count(), 0);
    await unlock();
    await button("本机起草待办", reference).click();
    assert.equal(await reference.getByLabel("待办标题").inputValue(), title);
    const create = button("确认创建待办", reference);
    assert.ok(await create.isDisabled());
    await fits(reference);
    assert.deepEqual(await commands(), ["browser_reference_take","browser_reference_take"]);
    await unlock();
    await create.evaluate(el => {el.click(); el.click();});
    await modal.waitFor({state:"detached"});
    await page.getByText("已从网页资料创建待办",{exact:true}).waitFor();
    assert.deepEqual(await commands(), ["browser_reference_take","browser_reference_take","mutate_tasks"]);
    const operation = (await calls()).at(-1).args.operation;
    assert.equal(operation.type, "create");
    assert.equal(operation.title, title);
    assert.equal(operation.dueDate, null);
    assert.equal(operation.dueTime, null);
    assert.equal(await input.inputValue(), original);
    assert.deepEqual(await page.evaluate(() => window.todoFixture.tasks.map(task=>task.title)), ["原待办",title]);

    await page.reload();
    const receipt = await open("根据结果起草下一步");
    const text = receipt.getByLabel(/网页资料/);
    const goal = receipt.getByLabel("希望下一步做什么");
    assert.equal(await text.inputValue(), "会议资料\n仅供本机核对");
    const propose = button("AI 建议下一步", receipt);
    const confirm = button("确认发送并分析", receipt);
    await text.fill("示例验证码");
    await propose.click();
    await receipt.getByText(/可能包含敏感内容/).waitFor();
    assert.deepEqual(await commands(), []);
    await text.fill("会议资料");
    await propose.click();
    await receipt.getByText(/模拟模型.*isolated.*model.example.org/).waitFor();
    assert.ok(await confirm.isDisabled());
    await button("取消发送",receipt).click();
    assert.deepEqual(await commands(), ["read_ai_settings"]);
    await unlock();
    await propose.click();
    await confirm.waitFor();
    await goal.fill("准备一段短备注");
    assert.equal(await confirm.count(), 0);
    assert.deepEqual(await commands(), ["read_ai_settings","read_ai_settings"]);

    const analyze = async suggestion => {
      await data({suggestion});
      await unlock();
      await propose.click();
      await confirm.waitFor();
      const count = (await calls()).length;
      await unlock();
      await confirm.evaluate(el => {el.click(); el.click();});
      await propose.waitFor();
      const log = await calls();
      assert.equal(log.length, count + 1);
      const {cmd,args} = log.at(-1);
      assert.equal(cmd, "browser_suggest");
      assert.equal(args.approved, true);
      assert.equal(args.goal, "准备一段短备注");
      assert.equal(args.excerpt, "会议资料");
      assert.equal(args.config.model, "isolated");
      assert.ok(args.requestId);
      assert.deepEqual(Object.keys(args).sort(),["approved","config","excerpt","goal","requestId"]);
    };
    const edit = button("编辑网页草稿",receipt);
    for (const invalid of [
      {action:"click",summary:"直接操作",text:"下一页"},
      {action:"fill",summary:"插入变量",text:"{{待办.标题}}"},
      {action:"todo",text:"缺少摘要"},
      {action:"read",summary:"指定越权网址",text:"",url:"https://example.org/other"},
      {action:"fill",summary:"指定控件",text:"备注",target:"标题"},
      {action:"read",summary:"读取不应带正文",text:"伪造内容"},
      {action:"todo",summary:"标题超长",text:"字".repeat(121)},
      {action:"search",summary:"搜索词超长",text:"字".repeat(121)},
      {action:"search",summary:"多行搜索词",text:"第一行\n第二行"},
      {action:"fill",summary:"敏感内容",text:"验证码"},
      {action:"todo",summary:"空白标题",text:" "},
    ]) {
      await analyze(invalid);
      await receipt.getByText(/未获得可核对的建议/).waitFor();
      assert.equal(await edit.count(),0);
      assert.equal(await button("确认创建待办",receipt).count(),0);
    }
    // A slash in a proposed title is data too. The user can abandon the
    // suggestion without creating a task or approving any browser action.
    await analyze({action:"todo",summary:"建议待办",text:title});
    assert.equal(await receipt.getByLabel("待办标题").inputValue(), title);
    assert.equal(await edit.count(),0);
    await text.fill("已修改的会议资料");
    assert.equal(await button("确认创建待办",receipt).count(),0);
    await text.fill("会议资料");
    await analyze({action:"fill",summary:"仅作草稿",text:"核对会议安排"});
    await receipt.getByText("仅作草稿",{exact:true}).waitFor();
    assert.ok(await edit.isDisabled());
    await fits(receipt);
    await unlock();
    await edit.click();
    await unlock();
    assert.ok(await modal.getByRole("checkbox",{name:"仅后台操作", exact:true}).isChecked());
    assert.equal(await modal.getByRole("combobox",{name:"网页操作"}).getAttribute("value"),"fill");
    assert.equal(await modal.getByLabel("网页地址",{exact:true}).inputValue(),"");
    assert.equal(await modal.getByLabel("控件名称",{exact:true}).inputValue(),"");
    assert.equal(await modal.getByLabel("预填内容",{exact:true}).inputValue(),"核对会议安排");
    assert.ok(await button("预览操作",modal).isDisabled());
    assert.ok((await commands()).every(cmd => ["read_ai_settings","browser_suggest"].includes(cmd)));
    assert.equal(await page.evaluate(() => window.todoFixture.tasks.length),1);
    assert.deepEqual(errors,[]);
    console.log("PASS Chrome follow-up, literal todo, consent and untrusted suggestions", platform, width, height);
  } catch (error) {
    console.error(errors, await modal.allInnerTexts().catch(()=>[]));
    throw error;
  } finally { await page.close(); }
}

try {
  await server.listen();
  browser = await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE || undefined});
  await exercise("MacIntel",440,680,"light");
  await exercise("Win32",320,340,"dark");
} finally {
  await browser?.close();
  await server.close();
}
