import assert from "node:assert/strict";
import { batchListSources } from "../src/batchList.ts";

const examples = [
  [["- 明天交周报", "- 明天开会"], ["明天交周报", "明天开会"]],
  [["• 手机", "• 3.5 mm 耳机"], ["手机", "3.5 mm 耳机"]],
  [["* 项目 A", "* 项目 B"], ["项目 A", "项目 B"]],
  [["1. 开会", "2. 3.5 mm 耳机"], ["开会", "3.5 mm 耳机"]],
  [["1) 开会", "2) 2027 年报告"], ["开会", "2027 年报告"]],
  [["1、开会", "2、修订"], ["开会", "修订"]],
  [Array.from({length:50},(_,i)=>`${i+1}. 第${i+1}项`), Array.from({length:50},(_,i)=>`第${i+1}项`)],
  [["明天交周报", "明天开会"], null],
  [["- 一条"], null],
  [["1. 开会", "3. 跟进"], null],
  [["1. 开会", "2) 跟进"], null],
  [["2. 开会", "3. 跟进"], null],
  [["1. 开会", "1. 跟进"], null],
  [["- 一条", "• 另一条"], null],
  [["- [x] 完成", "- [ ] 待办"], null],
  [["1. [x] 完成", "2. [ ] 待办"], null],
  [["3.5 mm 耳机 明天9:00", "2027-01-01 报告"], null],
  [["-5℃ 冷库", "-10℃ 冷柜"], null],
  [["- 5℃ 冷库", "- 10℃ 冷柜"], null],
  [["- 明天9:00 开会", "普通文本"], null],
];
for (const [input,expected] of examples) assert.deepEqual(batchListSources(input),expected,JSON.stringify(input));

const bullet = "- 明天 9:00 交周报，提前15分钟提醒\r\n- 明天下午三点开会\r\n\r\n- 后天上午十点确认预算";
const numbered = "1. 开会 明天 9:00\n2. 明天下午三点开会\n3. 3.5 mm 耳机 明天 9:00";
const tomorrow = "2027-01-01";
const followingDay = "2027-01-02";

// Called by both actual window entry-point suites. All IPC calls are captured
// by their existing fixtures; no production data or service is contacted.
export async function verifyBatchList(page, entry, screenshotPath) {
  const quick = entry === "quick";
  const input = quick ? page.getByRole("combobox",{name:"今天要做什么？"}) :
    page.getByRole("textbox",{name:"添加待办",exact:true});
  const state = () => page.evaluate(quick=> {
    const fixture = quick ? window.quickFixture : window.todoFixture;
    return {calls:fixture.calls,tasks:fixture.tasks};
  },quick);
  const dialog = page.getByRole("dialog",{name:"批量添加"});
  const button = name => dialog.getByRole("button",{name,exact:true});
  const titles = () => dialog.locator(".title-line input").evaluateAll(nodes=>nodes.map(el=>el.value));
  const summaries = () => dialog.locator(".summary").allInnerTexts();
  const paste = async text => {
    assert.equal(await input.evaluate((el,value)=>{
      const data = new DataTransfer(); data.setData("text/plain",value);
      return el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    },text),false);
    await dialog.waitFor();
    if(quick) await page.setViewportSize({width:page.viewportSize().width,height:366});
  };
  const cancel = async () => {
    await button("取消").click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(await input.inputValue(),"未提交的原文");
  };
  const details = async index => {
    const summary=dialog.locator(".summary").nth(index-1);
    if(await summary.getAttribute("aria-expanded") !== "true") await summary.click();
    return {
      date:dialog.getByLabel(`第 ${index} 项日期`),
      time:dialog.getByLabel(`第 ${index} 项时间`),
      lead:dialog.getByLabel(`第 ${index} 项提前分钟`)
    };
  };
  const readTiming = async index => {
    const {date,time,lead}=await details(index);
    return [await date.inputValue(),await time.inputValue(),await lead.count()?await lead.inputValue():""];
  };
  const fit = async () => {
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      el.querySelector(".batch-list").scrollWidth<=el.querySelector(".batch-list").clientWidth+1),
      "批量预览不能出现横向溢出");
    const footer = await dialog.locator("footer").boundingBox();
    assert.ok(footer && footer.y>=0 && footer.y+footer.height<=page.viewportSize().height+1,
      "确认和取消操作必须留在可见区域");
  };
  const noWrites = async () => {
    const value=await state();
    assert.equal(value.calls.length,0);
    assert.equal(value.tasks.length,0);
  };
  await input.waitFor();
  if(!quick) await page.getByText("本机保存 · 无需联网",{exact:true}).waitFor({state:"attached"});
  await input.fill("未提交的原文");

  for (const text of ["明天交周报\n明天开会","1. 开会\n3. 检查","- [x] 完成\n- [ ] 待办",
    "3.5 mm 耳机 明天9:00\n2027-01-01 报告","-5℃ 冷库\n-10℃ 冷柜","- 5℃ 冷库\n- 10℃ 冷柜"]) {
    await paste(text);
    assert.equal(await button("按清单识别").count(),0,"普通或含歧义的文本不能被清理");
    await cancel();
    await noWrites();
  }
  await paste(bullet);
  assert.deepEqual(await titles(),bullet.split(/\r?\n/).filter(Boolean));
  assert.ok((await summaries()).every(text=>text.includes("今天")));
  // Manual title was edited before recognition; later fields are edited after it.
  await dialog.getByLabel("第 1 项标题").fill("周报最终版");
  await button("按清单识别").press("Enter");
  assert.deepEqual(await titles(),["周报最终版","开会","确认预算"]);
  assert.deepEqual(await readTiming(1),[tomorrow,"09:00","15"]);
  assert.deepEqual(await readTiming(2),[tomorrow,"15:00",""]);
  assert.deepEqual(await readTiming(3),[followingDay,"10:00",""]);
  const second = await details(2);
  await second.date.fill("2027-01-03");
  await second.time.fill("16:30");
  await second.lead.fill("25");
  await button("撤销清单识别").click();
  assert.deepEqual(await titles(),["周报最终版","- 明天下午三点开会","- 后天上午十点确认预算"]);
  assert.deepEqual(await readTiming(1),["2026-12-31","",""]);
  assert.deepEqual(await readTiming(2),["2027-01-03","16:30","25"]);
  assert.deepEqual(await readTiming(3),["2026-12-31","",""]);
  await button("按清单识别").click();
  assert.deepEqual(await titles(),["周报最终版","开会","确认预算"]);
  assert.deepEqual(await readTiming(2),["2027-01-03","16:30","25"]);
  await dialog.getByRole("button",{name:"移除第 3 项",exact:true}).click();
  await button("撤销清单识别").click();
  await button("按清单识别").click();
  assert.deepEqual(await titles(),["周报最终版","开会"],"撤销不得恢复已移除项目");
  assert.deepEqual(await readTiming(2),["2027-01-03","16:30","25"]);
  await fit();
  await noWrites();
  // Avoid screenshots of empty browser decoration: capture actual dialog.
  if(screenshotPath) {
    if(quick) {
      const expanded=dialog.locator('.summary[aria-expanded="true"]');
      while(await expanded.count()) await expanded.first().click();
      await dialog.locator(".batch-list").evaluate(el=>el.scrollTop=0);
      await fit();
    }
    await dialog.screenshot({path:screenshotPath});
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await input.inputValue(),"未提交的原文");
  await noWrites();

  await paste(bullet);
  await button("按清单识别").click();
  const firstDetails = await details(1);
  await firstDetails.date.fill(""); // intentionally cleared date/time/lead
  await button("撤销清单识别").click();
  await button("按清单识别").click();
  assert.deepEqual(await readTiming(1),["","",""],"手动清空同样受到保护");
  const secondDetails = await details(2);
  assert.equal(await secondDetails.date.inputValue(),tomorrow);
  await dialog.locator(".details").nth(1).getByRole("button",{name:"保留原文",exact:true}).click();
  await button("撤销清单识别").click();
  await button("按清单识别").click();
  assert.equal((await titles())[1],"- 明天下午三点开会");
  assert.deepEqual(await readTiming(2),["2026-12-31","",""],"保留原文的主动决定也不能被覆盖");
  await cancel();
  await noWrites();

  await paste(Array.from({length:50},(_,i)=>`${i+1}. 检查事项${i+1}`).join("\r\n"));
  await button("按清单识别").click();
  assert.equal((await titles()).length,50);
  assert.equal((await titles())[49],"检查事项50");
  await fit();
  await cancel();
  await paste(Array.from({length:51},(_,i)=>`${i+1}. 检查事项${i+1}`).join("\n"));
  await dialog.getByText(/最多添加 50 项/).waitFor();
  assert.equal(await button("按清单识别").count(),0);
  assert.equal(await button("确认添加 51 项").count(),0);
  await cancel();
  await noWrites();

  // A known rejection reopens the unchanged edited preview. Successful commit
  // uses only the reviewed text; neither toggling nor cancelling had written.
  await paste(numbered);
  assert.equal((await titles())[0],"1. 开会");
  assert.match((await summaries())[0],/明天\s*09:00/);
  await button("按清单识别").click();
  assert.deepEqual(await titles(),["开会","开会","3.5 mm 耳机"]);
  await dialog.getByLabel("第 1 项标题").fill("项目开会");
  await page.evaluate(quick=>(quick?window.quickFixture:window.todoFixture).rejectBatch=true,quick);
  const confirm = button("确认添加 3 项");
  await confirm.click();
  // Both fixtures throw a typed BATCH_REJECTED error before writes.
  await dialog.getByText(/本次没有保存/).waitFor();
  assert.equal((await state()).tasks.length,0);
  assert.equal(await button("撤销清单识别").count(),1);
  assert.equal((await titles())[0],"项目开会");
  await confirm.evaluate(el=>{el.click();el.click();});
  await dialog.waitFor({state:"hidden"});
  await page.waitForFunction(quick=>(quick?window.quickFixture:window.todoFixture).tasks.length===3,quick);
  const firstWrite=await state();
  assert.equal(firstWrite.calls.length,2,"明确拒绝重提为新提交，双击不能重复");
  assert.deepEqual(firstWrite.tasks.map(t=>[t.title,t.dueDate,t.dueTime,t.completed]),[
    ["项目开会",tomorrow,"09:00",false],["开会",tomorrow,"15:00",false],
    ["3.5 mm 耳机",tomorrow,"09:00",false]]);
  assert.equal(await input.inputValue(),"未提交的原文");

  // Unknown receipt must retry the same immutable request and item IDs.
  await paste(bullet.split(/\r?\n/).filter(Boolean).slice(0,2).join("\n"));
  await button("按清单识别").click();
  await page.evaluate(quick=>(quick?window.quickFixture:window.todoFixture).failAfterCommit=true,quick);
  await button("确认添加 2 项").click();
  const retry = page.getByRole("button",{name:quick?"重试原待办":"重试保存",exact:true});
  await retry.waitFor();
  await dialog.waitFor({state:"hidden"});
  const first=await state();
  assert.equal(first.calls.length,3);
  assert.equal(first.tasks.length,5);
  const request=first.calls.at(-1), items=quick?request.items:request.operation.items;
  assert.equal(new Set(items.map(item=>item.id)).size,2);
  assert.deepEqual(items.map(item=>[item.title,item.dueDate,item.dueTime,item.schedule?.remindBefore]),[
    ["交周报",tomorrow,"09:00",15],["开会",tomorrow,"15:00",undefined]]);
  await retry.click();
  await retry.waitFor({state:"hidden"});
  const after=await state();
  assert.equal(after.calls.length,4);
  assert.deepEqual(after.calls.at(-1),request);
  assert.deepEqual(after.tasks,first.tasks);
  assert.equal(await input.inputValue(),"未提交的原文");

  await paste("- 明天9点半导体会议\n- 明天 10:00 检查进度");
  await button("按清单识别").click();
  await dialog.getByText("时间与标题连续，请核对",{exact:true}).waitFor();
  assert.ok(await button("确认添加 2 项").isDisabled());
  await button("确认解析").click();
  assert.ok(await button("确认添加 2 项").isEnabled());
  // Toggling the parser's input invalidates the previous confirmation.
  await button("撤销清单识别").click();
  await button("按清单识别").click();
  assert.ok(await button("确认添加 2 项").isDisabled());
  // Undo keeps the edited reminder and its inferred time. The split in
  // “9点半导体” is still unresolved until the user reviews it.
  await (await details(1)).lead.fill("15");
  await button("撤销清单识别").click();
  assert.deepEqual(await readTiming(1),[tomorrow,"09:30","15"]);
  assert.ok(await button("确认添加 2 项").isDisabled());
  await button("确认解析").click();
  assert.ok(await button("确认添加 2 项").isEnabled());
  await cancel();
  assert.equal((await state()).calls.length,4);
  console.log(`PASS batch-list ${entry} ${page.viewportSize().width}px — optional preview, edits/undo, 50/51, cancellation, known/unknown receipt`);
}
