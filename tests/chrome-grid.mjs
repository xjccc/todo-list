import assert from "node:assert/strict";

// Exercise the actual bundled expression. The scoped paste event runs in
// Chromium, while the platform adapter is tested separately in Rust.
export async function gridCases({ page, render, invoke, form, request, writes, before }) {
  const inner = form.slice(form.indexOf("<form>"));
  const heading = "<h2>成员甲</h2>";
  await render(heading + "<iframe></iframe>");
  await page.locator("iframe").evaluate((el, html) => { el.contentDocument.body.innerHTML = html; }, inner);
  const frame = await invoke();
  assert.deepEqual(frame.cells, before.cells);
  const after = await invoke({ writes, expected: frame.stamp });
  assert.deepEqual(after.cells[2], ["", ...writes[0].cells]);
  assert.equal(await page.frameLocator("iframe").locator("select").first().inputValue(), "in-progress");
  assert.deepEqual(await invoke({ writes, expected: frame.stamp }), { error: "CHANGED" });

  const row = (name, head = false) => '<div role="row"><div role="rowheader">' + name + '</div>'
    + request.headers.map(name => head ? '<div role="columnheader">' + name + '</div>'
      : '<div role="gridcell" tabindex="-1" style="min-height:15px"></div>').join("") + '</div>';
  const grid = heading + '<div role="grid" aria-readonly="false" aria-rowcount="4" aria-colcount="5">'
    + '<canvas aria-hidden="true"></canvas>' + row("", true) + row("本周工作") + row("") + row("下周计划") + "</div>";
  await render(grid);
  const initial = await invoke();
  assert.equal(initial.mode, "paste");
  assert.deepEqual(initial.cells[0], ["", ...request.headers]);
  assert.equal(initial.cells.length, 4);
  const select = { expected: initial.stamp, select: 1 };
  assert.deepEqual(await invoke({ expected: initial.stamp, writes }), { error: "UNWRITABLE" });
  assert.deepEqual(await invoke({ ...select, select: 0 }), { error: "UNWRITABLE" });
  await page.evaluate(() => {
    const grid = document.querySelector('[role="grid"]');
    window.pastes = 0;
    grid.addEventListener("click", ({target}) => {
      grid.querySelectorAll('[aria-selected]').forEach(el => el.removeAttribute("aria-selected"));
      target.setAttribute("aria-selected", "true");
    });
    grid.addEventListener("paste", e => {
      e.preventDefault();
      window.pastes++;
      const start = [...grid.querySelectorAll('[role="row"]')].indexOf(e.target.parentElement);
      e.clipboardData.getData("text/plain").split("\n").forEach((row, index) => {
        row.split("\t").forEach((value, col) => {
          grid.querySelectorAll('[role="row"]')[start+index].children[col+1].textContent = value;
        });
      });
    });
  });

  const paste = async (index, data) => {
    const stamp = (await invoke()).stamp;
    const start = { expected: stamp, select: index };
    assert.deepEqual(await invoke(start), { selected: index });
    const batch = data.split("\n").map((line, offset) => ({ index: index + offset, cells: line.split("\t") }));
    assert.deepEqual(await invoke({ ...start, batch }), { selected: index });
  };
  await paste(1, "项目甲\t进行中\t核对\t2026-12-25\n项目乙\t\t复查\t");
  const first = await invoke();
  assert.deepEqual(first.cells[1], ["本周工作", "项目甲", "进行中", "核对", "2026-12-25"]);
  assert.deepEqual(first.cells[2], ["", "项目乙", "", "复查", ""]);
  assert.deepEqual(await invoke(select), { error: "CHANGED" });
  assert.deepEqual(await invoke({ ...select, expected: first.stamp }), { error: "UNWRITABLE" });
  await paste(3, "项目丙\t\t复查\t");
  assert.equal((await invoke()).cells[3][1], "项目丙");
  assert.equal(await page.evaluate(() => window.pastes), 2);

  await render(grid);
  const fresh = (await invoke()).stamp;
  assert.deepEqual(await invoke({ expected: fresh, select: 1 }), { error: "CHANGED" });
  await render(grid.replace('aria-rowcount="4"', ""));
  assert.equal((await invoke()).error, "CANVAS");
  await render(grid.replace('role="rowheader">本周工作', 'role="rowheader" aria-rowspan="2">本周工作')
    .replace('<div role="rowheader"></div><div role="gridcell"', '<div role="gridcell"'));
  assert.equal((await invoke()).cells[2][0], "");
  assert.equal((await invoke({ check: [{ index: 2, cells: ["﹦bad", "", "", ""] }] })).error, "TEXT");
  await render(grid.replace('aria-rowcount="4"', 'aria-rowcount="40"'));
  assert.equal((await invoke()).error, "CANVAS");
  await render(grid.replace('tabindex="-1"', 'aria-readonly="true" tabindex="-1"'));
  assert.equal((await invoke()).writable[1][1], false);
  for (const unsafe of ['aria-haspopup="listbox"', 'data-actual-value="已填"', 'data-formula="隐藏公式"']) {
    await render(grid.replace('tabindex="-1"', unsafe + ' tabindex="-1"'));
    assert.equal((await invoke()).error, "CANVAS");
  }
  await render(grid.replace(/<div role="gridcell"[^>]*><\/div>/, '<input role="gridcell" value="已填"/>'));
  assert.equal((await invoke()).error, "CANVAS");
  await render(grid.replace('tabindex="-1"', 'aria-label="已有内容" tabindex="-1"'));
  assert.equal((await invoke()).error, "CANVAS");
}
