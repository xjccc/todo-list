import assert from "node:assert/strict";

export async function exerciseActionResults(page, modal, button) {
  const banner = page.locator(".action-result");
  const load = (rows) => page.evaluate(rows => {
    window.todoFixture.actionResults = rows;
    window.dispatchEvent(new Event("focus"));
  }, rows);
  const success = { seq:1, name:"整理表格", stepIndex:1, status:"succeeded" };
  const failed = { seq:2, name:"更新项目", stepIndex:2, status:"failed" };
  const unknown = { seq:3, name:"提交工时", stepIndex:0, status:"unknown" };
  const input = page.getByRole("textbox",{name:"添加待办",exact:true});
  await input.focus();
  await load([success]);
  await banner.getByText("整理表格 · 执行成功").waitFor();
  assert.equal(await modal.isVisible(),false);
  assert.ok(await input.evaluate(el=>document.activeElement===el));
  assert.ok(await banner.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight));
  if (process.env.TODO_SHOTS) await page.screenshot({path:process.env.TODO_SHOTS+"/action-result-"+page.viewportSize().width+".png"});
  await page.evaluate(()=>window.todoFixture.holdResults=true);
  await load([success]);
  await page.waitForFunction(()=>!!window.todoFixture.releaseResults);
  await button("收起操作结果").click();
  await page.evaluate(()=>window.todoFixture.releaseResults());
  await load([success]);
  await banner.waitFor({state:"hidden"});
  await load([failed,success]);
  await banner.getByText("更新项目 · 第 3 步 · 执行失败").waitFor();
  await load([unknown,failed,success]);
  await banner.getByText("1 项失败 · 1 项待核对").waitFor();
  // A later success cannot dismiss either warning or take focus from a draft.
  const mixed = [{...success,seq:4}, unknown, failed, success];
  await input.focus();
  await load(mixed);
  await banner.getByText("1 项失败 · 1 项待核对 · 1 项成功").waitFor();
  assert.ok(await banner.evaluate(el => el.classList.contains("warning")));
  assert.ok(await input.evaluate(el => document.activeElement === el));
  assert.equal(await modal.isVisible(),false);
  await page.evaluate(() => {
    window.automationFixture.runs=[{id:2,taskId:"local",ruleId:"update",name:"更新项目",
      stepIndex:2,status:"failed",scheduledAt:"2027-01-01 10:00",detail:"读取失败",reason:"读取失败",output:""}];
  });
  await button("查看操作结果").click();
  await modal.getByText("更新项目",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.automationFixture.starts),[]);
  await button("关闭执行中心").click();
  await banner.waitFor({state:"hidden"});
  await load(mixed);
  await page.clock.fastForward(3100);
  assert.equal(await banner.isVisible(),false);
  await load([{...success,seq:5,status:"bad"}]);
  await page.clock.fastForward(3100);
  assert.equal(await banner.isVisible(),false);
  // Each viewport starts a new context; exercise a later completion after dismissal.
  await load([{...success,seq:5}]);
  await banner.getByText("整理表格 · 执行成功").waitFor();
  await button("收起操作结果").click();
}
