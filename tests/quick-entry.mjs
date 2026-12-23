import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
const port=Number(process.env.TODO_QUICK_TEST_PORT||1437),base="http://127.0.0.1:"+port;
const server=spawn(process.execPath,["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port",String(port),"--strictPort"],{stdio:"inherit"});
let browser;
function fixture(){
  window.isTauri=true;
  const state=window.quickFixture={calls:[],tasks:[],receipts:new Map(),callbacks:new Map(),events:new Map(),next:0,hidden:0,failAfterCommit:false,delay:false,failHide:false};
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:"quick-entry"},currentWebview:{label:"quick-entry"}},
    transformCallback:(handler)=>{const id=++state.next;state.callbacks.set(id,handler);return id;},
    invoke:async(command,args)=>{
      if(command==="plugin:event|listen"){state.events.set(args.event,args.handler);return args.handler;}
      if(command==="plugin:event|unlisten"){state.events.delete(args.event);return null;}
      if(command==="hide_quick_entry"){state.hidden++;if(state.failHide)throw "模拟窗口关闭失败";return null;}
      if(command==="quick_entry_submit"){
        state.calls.push(structuredClone(args));
        if(state.delay)await new Promise(resolve=>setTimeout(resolve,300));
        if(!state.receipts.has(args.operationId)){
          state.receipts.set(args.operationId,JSON.stringify(args));
          state.tasks.push({id:args.id,title:args.title,dueDate:args.day});
          if(state.failAfterCommit){state.failAfterCommit=false;throw "模拟保存后响应丢失";}
        }else if(state.receipts.get(args.operationId)!==JSON.stringify(args))throw "重复请求不同";
        return null;
      }
      throw Error("Unexpected IPC: "+command);
    }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
  state.emit=(name)=>state.callbacks.get(state.events.get(name))?.({event:name,payload:null,id:state.events.get(name)});
}
try{
  for(let i=0;i<50;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await sleep(200);}
  browser=await chromium.launch({headless:true,...(process.env.TODO_CHROMIUM?{executablePath:process.env.TODO_CHROMIUM,args:["--no-sandbox"]}:{})});
  for(const scheme of ["light","dark"]){
    const page=await browser.newPage({viewport:{width:520,height:235},colorScheme:scheme,timezoneId:"Asia/Shanghai"});
    await page.clock.setFixedTime(new Date("2026-12-23T04:00:00Z"));
    await page.addInitScript(fixture);
    await page.goto(base);
    const input=page.getByRole("textbox",{name:"今天要做什么？"});
    await input.waitFor();
    await page.waitForFunction(()=>document.activeElement?.id==="quick-title");
    assert.equal(await page.locator(".todo").count(),0);
    await input.fill("写明天的计划");
    if(process.env.TODO_QUICK_SCREENSHOT)await page.screenshot({path:process.env.TODO_QUICK_SCREENSHOT.replace(".png","-"+scheme+".png")});
    await input.evaluate(node=>{node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));node.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true}));});
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),0);
    await input.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
    await input.press("Escape");
    await page.waitForFunction(()=>window.quickFixture.hidden===1);
    assert.equal(await input.inputValue(),"");
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),0);
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await page.waitForFunction(()=>document.activeElement?.id==="quick-title");
    await input.fill("复盘用户输入");
    await page.evaluate(()=>{window.quickFixture.failAfterCommit=true;window.quickFixture.delay=true;});
    await input.press("Enter");await input.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),1);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),1);
    const request=await page.evaluate(()=>window.quickFixture.calls[0]);
    assert.equal(request.day,"2026-12-23");
    assert(await input.evaluate(el=>el.readOnly));
    await input.press("Escape");
    await page.waitForFunction(()=>window.quickFixture.hidden===2);
    assert.equal(await input.inputValue(),"复盘用户输入");
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await page.getByRole("button",{name:"重试原待办"}).click();
    await page.waitForFunction(()=>window.quickFixture.hidden===3);
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),1);
    assert.deepEqual(await page.evaluate(()=>window.quickFixture.calls[1]),request);
    assert.equal(await input.inputValue(),"");
    await page.evaluate(()=>window.quickFixture.emit("quick-entry-focus"));
    await input.fill("确认保存后关闭失败");
    await page.evaluate(()=>{window.quickFixture.failHide=true;});
    await input.press("Enter");await page.getByRole("alert").waitFor();
    assert.equal(await page.evaluate(()=>window.quickFixture.tasks.length),2);
    assert.equal(await input.inputValue(),"");
    assert.equal(await page.getByRole("button",{name:"添加 · Enter"}).isDisabled(),true);
    await page.evaluate(()=>{window.quickFixture.failHide=false; window.quickFixture.emit("quick-entry-close-requested");});
    await page.waitForFunction(()=>window.quickFixture.hidden===5);
    assert.equal(await page.evaluate(()=>window.quickFixture.calls.length),3);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await page.close();
    console.log("Quick-entry "+scheme+" PASS: focus, IME, Escape, repeated Enter, exact retry, close failure.");
  }
}finally{await browser?.close();server.kill();}
