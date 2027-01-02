import assert from "node:assert/strict";

export async function exercisePastedGrid(modal, data) {
  const toggle = modal.getByText("核对原表空行", { exact: true });
  await toggle.click();
  const area = modal.getByRole("textbox", { name: "原表内容" });
  const header = "\t项目名称\t项目阶段\t工作内容/计划\t任务完成时间\n";
  const cur = "本周工作\t接口联调\t测试中\t完成联调\t\n";
  const empty = "\t\t\t\t\n";
  const next = "下周计划\t\t\t\t";
  const before = (await data()).copied;
  for (const [source, issue] of [
    [header + cur + next, "空行不足"],
    [header + cur.replace("测试中", "已上线") + empty + next, "同名项目"],
    [header + empty + next, "分区"],
    [header + cur + empty + "下周计划\t\t\t", "列数"],
    [header.replace("项目名称", "其他") + cur + empty + next, "表头"],
  ]) {
    await area.fill(source);
    await modal.locator(".grid-assist [role=alert]").filter({ hasText: issue }).waitFor();
    assert.equal(await modal.locator(".copy-rows").count(), 0);
    assert.equal((await data()).copied, before);
  }
  await area.fill(header + cur + empty + next);
  await modal.getByText(/已跳过 1 行相同记录/).waitFor();
  await modal.getByRole("button", { name: "复制本周工作 · B3:E3", exact: true }).click();
  assert.equal((await data()).copied, "缺陷修复\t\t待确认\t2026-12-25");
  await modal.getByRole("button", { name: "复制下周计划 · B4:E4", exact: true }).click();
  assert.equal((await data()).copied, "复测\t\t复测回归\t");
  // Rapid close/reopen can coalesce two native details toggle events.
  await toggle.evaluate(summary => { summary.click(); summary.click(); });
  assert.equal(await area.inputValue(), "");
  assert.equal(await modal.locator(".copy-rows").count(), 0);
  await toggle.press("Enter");
  assert.equal(await modal.locator(".copy-rows").count(), 2);
  // The first render after opening must already hide unverified copies.
  const remaining = await toggle.evaluate(async summary => {
    summary.click();
    await Promise.resolve();
    return summary.closest(".grid-assist").querySelectorAll(".copy-rows").length;
  });
  assert.equal(remaining, 0);
  await toggle.click();
}
