import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The browser owns insertion. The fixture emulates the two separate canvas
// layers and a hidden editing host, including a nonempty formula editor.
export async function canvasCases(page, render, request) {
  const expression = readFileSync(new URL("../src-tauri/src/feishu/canvas_page.js",import.meta.url),"utf8");
  const invoke = async (action,extra={}) => JSON.parse(await page.evaluate(
    '(' + expression + ')(' + JSON.stringify({...request,action,...extra}) + ')'));
  const box=[96,51,143,27];
  const context=[[24,24,723,27],[24,51,72,27],[344,51,256,27]];
  const fixture = '<div class="page-block-children"><div data-block-type="heading3" data-block-id="person">成员甲</div>' +
    '<div data-block-type="sheet" data-block-id="table" data-record-id="record"><div class="embed-spreadsheet spread-loaded">' +
    '<canvas class="spreadsheet-canvas" width="1504" height="652" style="width:752px;height:326px"></canvas></div></div></div>';
  await render(fixture);
  await page.evaluate(() => {
    const canvas=document.querySelector("canvas");
    window.inputEvents=[];
    canvas.getContext("2d").fillStyle="white";
    canvas.getContext("2d").fillRect(0,0,canvas.width,canvas.height);
    const paint=(x,y,w,h)=>{
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.strokeStyle="rgb(51,109,244)";
      ctx.lineWidth=4;
      ctx.strokeRect(x*2-1,y*2-1,w*2,h*2);
    };
    canvas.addEventListener("mouseup",()=>{
      if (document.querySelector(".cell-wrapper-element")) return;
      const wrap=document.createElement("div");
      wrap.className="cell-wrapper-element";
      wrap.style.cssText="position:absolute;left:22px;top:22px;width:0;height:0;pointer-events:none";
      wrap.innerHTML='<div contenteditable="true"></div>';
      canvas.after(wrap);
      const input=wrap.firstChild;
      input.focus();
      input.addEventListener("keydown",event=>{
        if (event.key==="Escape") {
          wrap.style.width="0";
          wrap.style.height="0";
          wrap.querySelector("canvas")?.remove();
          wrap.querySelector(".selection-cursor")?.remove();
        }
      });
      document.addEventListener("paste",event=>{
        window.inputEvents.push(event.clipboardData.getData("text/plain"));
        event.preventDefault();
      });
      paint(24,24,723,297);
    });
    canvas.addEventListener("click",()=>{
      if (!window.typedBox) return;
      const [x,y,w,h]=window.typedBox;
      const wrap=document.querySelector(".cell-wrapper-element");
      wrap.style.left=(x-2)+"px";wrap.style.top=(y-2)+"px";
      wrap.firstChild.focus();
      paint(x,y,w,h);
      if (window.arrow) {
        const ctx=canvas.getContext("2d");
        ctx.fillStyle="rgb(143,149,158)";
        ctx.fillRect(2*(x+w)-30,2*y+22,13,8);
      }
    });
    canvas.addEventListener("dblclick",()=>{
      const wrap=document.querySelector(".cell-wrapper-element");
      wrap.style.cssText="position:absolute;left:94px;top:49.8px;width:146px;height:30px";
      wrap.insertAdjacentHTML("beforeend",'<canvas width="284" height="36"></canvas><div class="selection-cursor" style="left:4px"></div>');
      const ctx=wrap.querySelector("canvas").getContext("2d");
      ctx.fillStyle="white";ctx.fillRect(0,0,284,36);ctx.fillStyle="black";
      paint(96,51,143,27);
    });
  });
  const {anchor,width,height}=await invoke("inspect");
  assert.ok(anchor);
  assert.deepEqual([width,height],[752,326]);
  const ok={ok:true}, fail={ok:false};
  const select=action=>invoke(action,{anchor,box,context,marker:"todo-grid-"+"a".repeat(32),text:"示例甲"});
  assert.deepEqual(await invoke("preflight",{anchor,jobs:[{box,context,text:"甲"},{box,context,text:"﹦1"}]}),fail);
  assert.deepEqual(await invoke("preflight",{anchor,jobs:[{box,context,text:"甲"},{box:[344,51,31,27],context,text:"乙"}]}),fail);
  assert.deepEqual(await invoke("preflight",{anchor,jobs:[{box,context,text:"甲"}]}),ok);
  assert.deepEqual(await select("verify"),fail);
  assert.deepEqual(await invoke("range",{anchor:"expired"}),fail);
  await page.evaluate(()=>{
    const field=document.createElement("textarea");
    field.className="docx-selection-hidden-textarea";
    field.readOnly=true;
    field.value=" ";
    field.dataset.currentRootBlockId="block";
    field.style.cssText="position:absolute;left:-500px";
    document.body.appendChild(field);
    field.focus();
    field.select();
  });
  assert.deepEqual(await invoke("prime",{anchor:"replaced"}),fail);
  const corner=color=>page.evaluate(color=>{
    const ctx=document.querySelector("canvas").getContext("2d");
    ctx.fillStyle=color;
    ctx.fillRect(68,68,1,1);
  },color);
  await corner("black");
  assert.deepEqual(await select("prime"),fail);
  await corner("white");
  assert.deepEqual(await select("prime"),ok);
  assert.deepEqual(await page.evaluate(()=>window.events.filter(e=>e==="click")),["click"]);
  assert.deepEqual(await select("range"),ok);
  assert.deepEqual(await select("focus"),ok);
  // Only the sheet's own read-only, offscreen proxy should get the marker.
  // Observe the event in this headless page, without reading the clipboard.
  await page.evaluate(()=>{
    window.markers=[];
    document.addEventListener("copy",event=>{
      window.markers.push(event.clipboardData.getData("application/x-todo-grid-copy"));
      event.preventDefault();
    });
    const input=document.querySelector(".cell-wrapper-element [contenteditable=true]");
    input.addEventListener("keydown",event=>{
      if(!["c","v"].includes(event.key) || !event.metaKey || event.isTrusted)return;
      const mode=window.proxyMode;
      if (mode==="missing") return;
      const proxy=document.createElement("textarea");
      proxy.dataset.sheetElement="sheetClipboard";
      proxy.style.cssText="position:absolute;top:"+(mode==="visible"?"5px":"-150px");
      proxy.readOnly=mode!=="editable";
      proxy.tabIndex=-1;
      proxy.value=" ";
      if (mode==="foreign") {
        const other=document.createElement("div");
        other.dataset.blockType="sheet";
        document.body.appendChild(other);
        other.appendChild(proxy);
      } else document.body.appendChild(proxy);
      if (mode==="duplicate") document.body.appendChild(proxy.cloneNode(true));
      proxy.focus();
      proxy.select();
    });
  });
  for (const mode of ["readonly","visible","editable","missing","duplicate","foreign","replacement"]) {
    await page.evaluate(mode=>window.proxyMode=mode,mode);
    const valid=mode==="readonly" || mode==="replacement";
    assert.deepEqual(await select("verify"),valid ? ok:fail);
    if (mode==="replacement")
      await page.locator('[data-block-id=table]').evaluate(el=>el.dataset.recordId="replacement");
    await page.keyboard.press("ControlOrMeta+c");
    assert.equal(await page.evaluate(()=>window.markers.at(-1)),mode==="readonly"?"todo-grid-"+"a".repeat(32):"");
    await page.keyboard.press("ControlOrMeta+c");
    assert.equal(await page.evaluate(()=>window.markers.at(-1)),"");
    await page.evaluate(()=>{
      document.querySelectorAll("textarea[data-sheet-element=sheetClipboard]").forEach(el=>el.remove());
      document.querySelector('[data-block-type=sheet]').dataset.recordId="record";
      document.querySelector(".cell-wrapper-element [contenteditable=true]").focus();
    });
  }
  assert.deepEqual(await select("check"),ok);
  assert.deepEqual(await invoke("edit",{anchor,box:[96,51]}),fail);
  assert.deepEqual(await select("edit"),ok);
  assert.deepEqual(await invoke("inspect"),fail);
  assert.deepEqual(await select("paste"),fail);
  const insert=(text,extra)=>invoke("empty",{anchor,box,context,text,...extra});
  for (const bad of ["=1","﹢foo","＝A5","甲\t乙","后\n行","\u200b甲","a".repeat(81)]) {
    assert.deepEqual(await insert(bad),fail);
  }
  assert.deepEqual(await insert("甲",{box:[344,51,256,27]}),fail);
  const pixel=value=>page.evaluate(value=>{
    const ctx=document.querySelector(".cell-wrapper-element canvas").getContext("2d");
    ctx.fillStyle=value;ctx.fillRect(2,2,1,1);ctx.fillStyle="black";
  },value);
  await page.evaluate(()=>getSelection().removeAllRanges());
  assert.deepEqual(await insert("甲"),fail);
  await page.evaluate(()=>getSelection().collapse(document.activeElement,0));
  await pixel("black");
  assert.deepEqual(await insert("甲"),fail);
  await pixel("white");
  assert.deepEqual(await page.evaluate(()=>window.inputEvents),[]);
  // Emulate a new value drawn after the editor closed, then a change in
  // the keydown handler itself. Neither may deliver text to any proxy.
  for(const mode of ["redraw","during","header","section","project","duringHeader","duringProject","redHeader","redSection","redProject","duringRedHeader","duringRedProject","foreign","readonly"]) {
    await page.evaluate(mode=>{
      window.proxyMode=mode;
      const c=document.querySelector("canvas.spreadsheet-canvas");
      const redraw=()=>{
        const ctx=c.getContext("2d");
        const [x,y]=mode.toLowerCase().includes("header") ? [242,65] :
          mode.toLowerCase().includes("project") ? [724,120] : mode.toLowerCase().includes("section") ? [80,120] : [242,120];
        ctx.fillStyle=mode.toLowerCase().includes("red") && mode!=="redraw" ? "#ff0000" : "black";ctx.fillRect(x,y,8,14);
      };
      window.redraw=redraw;
      if(mode.startsWith("during")) document.addEventListener("keydown",function onKey(event){
        if(event.key!=="v")return;
        document.removeEventListener("keydown",onKey);
        redraw();
      });
    },mode);
    assert.deepEqual(await insert("示例甲"),ok);
    if(["redraw","header","section","project","redHeader","redSection","redProject"].includes(mode)) await page.evaluate(()=>window.redraw());
    assert.deepEqual(await select("paste"),mode==="readonly" ? ok : fail);
    if(mode==="readonly") break;
    assert.deepEqual(await page.evaluate(()=>window.inputEvents),[]);
    await page.evaluate(()=>{
      document.querySelectorAll("textarea[data-sheet-element=sheetClipboard]").forEach(el=>el.remove());
      document.querySelector(".cell-wrapper-element [contenteditable=true]").focus();
      document.querySelector("canvas.spreadsheet-canvas").dispatchEvent(new MouseEvent("dblclick"));
    });
  }
  assert.deepEqual(await select("paste"),fail);
  assert.deepEqual(await page.evaluate(()=>window.inputEvents),["示例甲"]);
  await page.evaluate(()=>{
    document.querySelector("textarea[data-sheet-element]").remove();
    document.querySelector(".cell-wrapper-element [contenteditable=true]").focus();
  });
  for (const format of ["date","dropdown"]) {
    for(const moved of [true,false]){
      const box=format==="date"?[600,105,147,27]:[239,105,105,27];
      const args={anchor,box,format,text:format==="date"?"2026-12-31":"待测试",
        context:[[24,24,723,27],[24,51,72,81],[96,105,143,27]]};
      await page.evaluate(({box,format})=>{
        const canvas=document.querySelector("canvas.spreadsheet-canvas");
        const el=document.querySelector(".cell-wrapper-element");
        document.querySelector("textarea[data-sheet-element]")?.remove();
        el.firstChild.focus();
        el.style.left="22px";el.style.top="22px";
        const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,1504,652);
        ctx.strokeStyle="rgb(51,109,244)";ctx.lineWidth=4;ctx.strokeRect(47,47,1446,594);
        window.typedBox=box;window.arrow=format==="dropdown";
      },args);
      const count=await page.evaluate(()=>window.inputEvents.length);
      assert.deepEqual(await invoke("edit",args),ok);
      assert.deepEqual(await invoke("empty",args),ok);
      if(moved)await page.evaluate(()=>{
        const ctx=document.querySelector("canvas.spreadsheet-canvas").getContext("2d");
        ctx.fillStyle="black";ctx.fillRect(80,176,10,10);
      });
      assert.deepEqual(await invoke("paste",args),moved?fail:ok);
      assert.equal(await page.evaluate(()=>window.inputEvents.length),count+(moved?0:1));
    }
  }
  await page.locator('[data-block-id=table]').evaluate(el=>el.dataset.recordId="replacement");
  assert.deepEqual(await select("paste"),fail);
  await render(fixture+fixture);
  assert.deepEqual(await invoke("inspect"),fail);
}
