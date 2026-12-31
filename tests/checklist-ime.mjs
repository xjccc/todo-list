import assert from "node:assert/strict";

// Exercise the real checklist inside each of its parent forms, not a mounted
// stand-in. The caller owns the synthetic desktop IPC and the dialog lifetime.
export async function checkChecklistIme(page, dialog, context) {
  const inputs = dialog.getByRole("textbox", {name:/^准备事项 /});
  const add = dialog.getByRole("button", {name:"添加步骤", exact:true});
  const count = await inputs.count();
  const original = await inputs.evaluateAll(elements=>elements.map(el=>el.value));
  const before = await page.evaluate(()=>window.todoFixture.calls.length);
  const removeLast = async () => {
    const total = await inputs.count();
    await dialog.getByRole("button",{name:"移除步骤 "+total,exact:true}).click();
  };
  const checkOpen = async () => {
    assert.ok(await dialog.isVisible(), context+" parent form must remain open");
    assert.equal(await page.evaluate(()=>window.todoFixture.calls.length),before,context+" no mutation before explicit submission");
  };

  await add.click();
  const row = inputs.nth(count);
  assert.equal(await inputs.count(),count+1);
  assert.equal(await row.evaluate(el=>document.activeElement===el),true);
  await row.press("Enter");
  assert.equal(await inputs.count(),count+1,context+" empty Enter must not add a row");
  await checkOpen();

  // Chromium DOM key events model different IME/WebView reporting shapes.
  // Check whether default candidate handling is left available as well as
  // whether the application mutates its checklist.
  const results = [];
  for (const [name, start, isComposing, keyCode] of [
    ["isComposing",false,true,13],
    ["keyCode 229",false,false,229],
    ["active composition",true,false,13],
  ]) {
    await row.fill("带资料");
    const event = await row.evaluate((el,args)=>{
      if(args.start)el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:"zi"}));
      const key=new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter",code:"Enter",
        isComposing:args.isComposing,keyCode:args.keyCode});
      el.dispatchEvent(key);
      if(args.start)el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"资料"}));
      return {prevented:key.defaultPrevented,keyCode:key.keyCode,isComposing:key.isComposing};
    },{start,isComposing,keyCode});
    assert.equal(event.keyCode,keyCode,context+" synthetic keyCode was preserved");
    assert.equal(event.isComposing,isComposing,context+" synthetic composition flag was preserved");
    const actual = {name,...event,added:(await inputs.count())-count-1,content:await row.inputValue()};
    results.push(actual);
    await checkOpen();
    while(await inputs.count()>count+1)await removeLast();
  }
  console.log("Checklist IME",context,JSON.stringify(results));
  assert.deepEqual(results.map(({prevented,added,content})=>({prevented,added,content})),
    results.map(()=>({prevented:false,added:0,content:"带资料"})),context+" leave all IME confirmation keys to the input method");

  // CDP runs the browser's composition/commit path with no OS IME installed.
  // Confirm the committed Chinese text remains in the same editor and no
  // implicit parent-form submit occurs. Then a physical-style keyboard press
  // must add exactly one row and focus it.
  await row.fill("");
  await row.focus();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.imeSetComposition",{text:"dai",selectionStart:3,selectionEnd:3});
    await cdp.send("Input.insertText",{text:"带身份证"});
  } finally {await cdp.detach();}
  assert.equal(await row.inputValue(),"带身份证");
  assert.equal(await inputs.count(),count+1);
  await checkOpen();
  const repeatPrevented=await row.evaluate(el=>{
    const event=new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter",code:"Enter",repeat:true,keyCode:13});
    el.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(repeatPrevented,true,context+" repeated Enter must not implicitly submit");
  assert.equal(await inputs.count(),count+1,context+" holding Enter must not add extra rows");
  await row.press("Enter");
  assert.equal(await inputs.count(),count+2,context+" ordinary Enter adds exactly one step");
  assert.equal(await row.inputValue(),"带身份证");
  assert.equal(await inputs.last().evaluate(el=>document.activeElement===el),true);
  await checkOpen();
  if (process.env.TODO_IME_SHOTS) {
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),context+" dialog horizontal fit");
    await page.screenshot({path:process.env.TODO_IME_SHOTS+"/"+context+".png"});
  }

  while (await inputs.count()<20) await add.click();
  await inputs.last().fill("第20项");
  assert.equal(await add.isDisabled(),true);
  await inputs.last().press("Enter");
  assert.equal(await inputs.count(),20,context+" max count remains 20");
  assert.equal(await inputs.last().inputValue(),"第20项");
  await checkOpen();
  while(await inputs.count()>count)await removeLast();
  assert.deepEqual(await inputs.evaluateAll(elements=>elements.map(el=>el.value)),original);
  await checkOpen();
  console.log("PASS checklist actual keyboard, CDP commit, focus, empty/max and zero IPC",context);
}
