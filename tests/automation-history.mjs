import assert from "node:assert/strict";

// The visibility window is not an inventory. A cleanup preview may include
// executions not returned by automation_list. SQLite exercises the actual
// cutoff, transaction and replay checks independently of this IPC fixture.
function installHistory() {
  const state = window.automationFixture;
  const rule = { id:"edit", name:"更新需求", taskId:"local", enabled:true, trigger:"manual",
    steps:[{ kind:"draft", confirm:true }, { kind:"draft", confirm:true }] };
  const base = { taskId:rule.taskId, ruleId:rule.id, name:rule.name, status:"succeeded",
    scheduledAt:"2026-12-26 12:00", stepIndex:0, detail:"", output:"" };
  state.rules = [rule];
  state.runs = [
    { ...base, id:10, groupId:10, detail:"已修改状态" },
    { ...base, id:11, groupId:10, stepIndex:1, status:"failed", detail:"首次读取失败" },
    { ...base, id:12, groupId:10, stepIndex:1, output:"续做成功" },
    { ...base, id:13, groupId:13, stopped:true, output:"同一分钟另一次执行" },
    { ...base, id:14, groupId:14, name:"发送评论", status:"unknown", detail:"回执丢失" },
    { ...base, id:15, groupId:15, name:"填写计划", status:"failed", detail:"页面不可用", canResume:true },
    { ...base, id:16, name:"旧版未分组记录", status:"cancelled" },
  ];
  window.todoFixture.actionResults = [
    { seq:90, name:rule.name, stepIndex:1, status:"succeeded" },
    { seq:89, name:"另一条未读结果", stepIndex:0, status:"succeeded" },
  ];
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  const history = state.history = { previews:[], deletes:[] };
  api.invoke = async (command, args) => {
    if (command === "automation_history_preview") {
      history.previews.push(structuredClone(args));
      const snapshot = structuredClone(history.receipt);
      if (history.hold) {
        history.hold = false;
        await new Promise(resolve => history.release = resolve);
      }
      return snapshot;
    }
    if (command === "automation_history_delete") {
      history.deletes.push(structuredClone(args));
      if (history.failure) throw history.failure;
      state.runs = state.runs.filter(run => !history.remove.includes(run.groupId));
      if (history.remove.includes(10))
        window.todoFixture.actionResults = window.todoFixture.actionResults.filter(row => row.seq !== 90);
      return history.receipt.count;
    }
    return invoke(command, args);
  };
  window.dispatchEvent(new Event("focus"));
}

export async function exerciseAutomationHistory(page, modal, button, fits) {
  const group = id => modal.locator('article[data-group-id="' + id + '"]');
  const more = id => group(id).getByRole("button", { name:"更多操作", exact:true });
  const check = id => group(id).getByRole("checkbox");
  const fixture = () => page.evaluate(() => window.automationFixture);
  const confirm = button("确认删除");
  const cancel = button("取消");
  const plan = async (remove, options = {}) => {
    const receipt = { count:remove.length, resumable:0, unknown:0, token:"a".repeat(64), ...options };
    await page.evaluate(plan => Object.assign(window.automationFixture.history, plan), { receipt, remove });
    return receipt;
  };
  const preview = async (trigger, scope, receipt) => {
    await trigger.click();
    await modal.getByText("删除 " + receipt.count + " 条执行记录？").waitFor();
    const request = (await fixture()).history.previews.at(-1);
    if (scope.kind === "selected") request.scope.ids.sort((a,b) => a-b);
    assert.deepEqual(request, { scope });
    assert.ok(await confirm.isDisabled(), "首次确认需要防连点");
    const before = (await fixture()).history.deletes.length;
    await confirm.evaluate(el => el.click());
    assert.equal((await fixture()).history.deletes.length, before);
    await page.clock.fastForward(700);
  };
  const commit = async receipt => {
    const { previews, deletes } = (await fixture()).history;
    await confirm.click({ trial:true });
    await confirm.evaluate(el => { el.click(); el.click(); });
    await modal.getByText("已删除 " + receipt.count + " 条执行记录").waitFor();
    assert.deepEqual((await fixture()).history.deletes, [...deletes, { ...previews.at(-1), token:receipt.token }]);
  };
  const open = async (hold = false) => {
    await page.evaluate(installHistory);
    await page.locator(".action-result").getByText("2 项成功").waitFor();
    if (hold) {
      await page.evaluate(() => {
        window.todoFixture.holdResults = true;
        window.dispatchEvent(new Event("focus"));
      });
      await page.waitForFunction(() => !!window.todoFixture.releaseResults);
    }
    await button("更多设置").click();
    await button("执行中心").click();
    await group(10).waitFor();
  };

  await open(true);
  assert.equal(await group(10).count(), 1);
  assert.ok(await group(13).isVisible());
  assert.ok(await group(13).getByText("已取消", { exact:true }).isVisible());
  assert.ok(await group(13).getByText("第 1 步 · 执行成功", { exact:true }).isVisible());
  assert.ok(await group(10).getByText("执行成功", { exact:true }).isVisible());
  assert.equal(await group(10).getByText("已修改状态").isVisible(), false);
  await group(10).getByRole("button", { name:"展开步骤" }).press("Enter");
  await group(10).getByText("续做成功").waitFor();
  assert.match(await group(10).innerText(), /已修改状态[\s\S]*首次读取失败[\s\S]*续做成功/);
  await fits("history-expanded");
  await group(10).getByRole("button", { name:"收起步骤" }).click();
  const one = await plan([10]);
  await more(10).click();
  await preview(button("删除记录"), { kind:"selected", ids:[10] }, one);
  await cancel.click();
  assert.deepEqual((await fixture()).history.deletes, []);
  assert.ok(await group(10).isVisible());
  await more(10).click();
  await preview(button("删除记录"), { kind:"selected", ids:[10] }, one);
  await commit(one);
  await group(10).waitFor({ state:"detached" });
  assert.ok(await group(13).isVisible());
  const remaining = page.locator(".action-result").getByText("另一条未读结果 · 执行成功");
  await remaining.waitFor();
  await page.evaluate(() => window.todoFixture.releaseResults());
  await page.clock.fastForward(100);
  assert.ok(await remaining.isVisible(), "迟到的旧结果不得恢复已删除的记录");
  assert.deepEqual((await fixture()).runs.map(run => run.id), [13,14,15,16]);

  // A successful first step must not let the user discard an active group.
  await page.evaluate(() => {
    const runs = window.automationFixture.runs;
    const base = { ...runs[0], output:"", name:"未结束", detail:"等待核对" };
    runs.push({ ...base, id:20, groupId:20 });
    for (const [i,status] of ["pending","queued","approved","running","watching"].entries()) {
      runs.push({ ...base, id:21+i, groupId:i ? 21+i : 20, status, stepIndex:i ? 0 : 1 });
    }
  });
  await button("刷新执行中心").click();
  await group(20).getByRole("button", { name:"跳过" }).waitFor();
  assert.equal(await more(20).count(), 0);
  await button("管理").click();
  await button("全选").click();
  await button("删除（3）").waitFor();
  for (const id of [13,14,15]) assert.ok(await check(id).isChecked());
  for (const id of [20,22,23,24,25]) {
    assert.equal(await group(id).locator("input[type=checkbox]:enabled").count(), 0);
  }
  await button("取消全选").click();
  await check(15).check();
  await check(14).check();
  await group(15).evaluate(el => el.scrollIntoView({ block:"start" }));
  await fits("history-selection");
  const pair = await plan([14,15], { resumable:1, unknown:1, token:"b".repeat(64) });
  await preview(button("删除（2）"), { kind:"selected", ids:[14,15] }, pair);
  assert.match(await modal.innerText(), /删除后无法续做/);
  assert.match(await modal.innerText(), /外部操作可能已经生效/);
  await fits("history-warning");
  await commit(pair);
  assert.deepEqual((await fixture()).runs.map(run => run.id), [13,16,20,21,22,23,24,25]);

  // A stale preview cannot be replayed after a rejected write.
  await more(13).click();
  await preview(button("删除记录"), { kind:"selected", ids:[13] }, await plan([13]));
  await page.evaluate(() => window.automationFixture.history.failure = "记录已变化，请重新核对");
  await confirm.click();
  await modal.getByText(/记录已变化/).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.ok(await group(13).isVisible());
  const state = await fixture();
  assert.equal(state.history.deletes.length, 3);
  assert.deepEqual([state.decisions,state.writes,state.starts,state.resumptions], [[],[],[],[]]);
  assert.equal(state.rules.length, 1);

  for (const days of [7,30,0]) {
    await page.reload();
    await open();
    await button("管理").click();
    await button("批量清理").click();
    if (days === 7) {
      // Cancel while the first preview is in flight. Its response must never
      // supply the confirmation token for a newly selected scope.
      await plan([], { count:41, token:"d".repeat(64) });
      await page.evaluate(() => window.automationFixture.history.hold = true);
      await button("全部已结束").click();
      await page.waitForFunction(() => !!window.automationFixture.history.release);
      await cancel.click();
    }
    if (days === 30) {
      await plan([], { count:0 });
      await button("30 天前").click();
      await modal.getByText(/没有符合条件/).waitFor();
      assert.equal(await confirm.count(), 0);
      await cancel.click();
      await plan([], { count:1, token:"invalid" });
      await button("30 天前").click();
      await modal.getByRole("alert").filter({ hasText:"无法核对" }).waitFor();
      assert.equal(await confirm.count(), 0);
      await cancel.click();
      assert.deepEqual((await fixture()).history.deletes, []);
    }
    const receipt = await plan(days ? [] : [10,13,14,15], { count:days ? 5 : 104, token:"c".repeat(64) });
    const scope = days ? { kind:"older", days } : { kind:"all" };
    await preview(button(days ? days + " 天前" : "全部已结束"), scope, receipt);
    if (days === 7) await page.evaluate(() => window.automationFixture.history.release());
    if (!days) await fits("history-cleanup");
    await commit(receipt);
    if (!days) await group(10).waitFor({ state:"detached" });
    assert.deepEqual((await fixture()).history.deletes, [{ scope, token:receipt.token }]);
  }
}
