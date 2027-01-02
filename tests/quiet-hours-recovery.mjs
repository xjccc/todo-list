import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { installDesktopFixture } from './desktop-fixture.mjs';
const server = await createServer({server:{host:'127.0.0.1',port:0,strictPort:false},logLevel:'error'});
const baseline = process.env.QUIET_EXPECT_VULNERABLE === '1';
const hours={lunch:{enabled:false,start:'12:00',end:'13:30'},night:{enabled:false,start:'22:00',end:'07:00'},passHigh:false,pauseUntil:null};
let browser;
async function check(entry,width,colorScheme) {
  const page=await browser.newPage({viewport:{width,height:620},timezoneId:'Asia/Shanghai',colorScheme});
  page.setDefaultTimeout(6000);
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-30T06:15:00Z'));
  await page.addInitScript({content:`
    (${installDesktopFixture.toString()})({tasks:[],material:'liquidGlass'});
    const fx=window.quietFx={hours:${JSON.stringify(hours)},saves:[],reads:[],failRead:false,loseResponse:false,holdListing:false,holdSave:false};
    window.todoFixture.reminders=true;
    const api=window.__TAURI_INTERNALS__,fallback=api.invoke;
    api.invoke=async (cmd,args)=>{
      if(cmd==='reminder_center'){
        fx.reads.push({listing:args.listing,failed:fx.failRead});
        if(fx.failRead)throw '模拟读取失败';
        const result=structuredClone({now:'2026-12-30 14:15',hours:fx.hours,enabled:true,muted:!!fx.hours.pauseUntil,entries:[]});
        if (!args.listing && fx.holdConfirmation) {
          fx.holdConfirmation = false;
          return new Promise(resolve => { fx.releaseConfirmation = () => resolve(result); });
        }
        if(args.listing&&fx.holdListing){fx.holdListing=false; return new Promise(resolve=>{fx.releaseListing=()=>{resolve(result);};});}
        return result;
      }
      if(cmd==='save_quiet_hours'){
        fx.saves.push(structuredClone(args));
        const pause=args.pauseMinutes;
        fx.hours={...structuredClone(args.hours),pauseUntil:pause===undefined||pause===null?fx.hours.pauseUntil:pause===0?null:'2026-12-30 14:45'};
        if(fx.holdSave){fx.holdSave=false; await new Promise(resolve=>{fx.releaseSave=resolve;});}
        if(fx.loseResponse){fx.loseResponse=false;throw '模拟提交回执丢失';}
        return;
      }
      return fallback(cmd,args);
    };`});
  const snapshot=()=>page.evaluate(()=>({hours:window.quietFx.hours,saves:window.quietFx.saves,reads:window.quietFx.reads}));
  const button=name=>page.getByRole('button',{name,exact:true});
  try {
    await page.goto(server.resolvedUrls.local[0]);
    if(entry==='settings')for(const name of ['更多设置','应用设置','提醒']) await button(name).click();
    else await button('提醒中心').click();
    const quiet=page.locator('details.quiet'); await quiet.locator('summary').click();
    const lunch=quiet.getByRole('checkbox',{name:'午休免打扰'});
    const night=quiet.getByRole('checkbox',{name:'夜间免打扰'});
    const retry=quiet.getByRole('button',{name:'重新读取免打扰设置'});
    const readAlert=quiet.getByRole('alert').filter({hasText:'暂时无法读取免打扰设置'});
    await lunch.waitFor();
    await page.evaluate(lost=>{window.quietFx.failRead=true;window.quietFx.loseResponse=lost;},colorScheme==='dark');
    await lunch.click(); await readAlert.waitFor();
    let state=await snapshot(); assert.equal(state.saves.length,1); assert.equal(state.hours.lunch.enabled,true);
    if(baseline){
      assert.equal(await lunch.isChecked(),false); assert.equal(await night.isEnabled(),true);
      await night.click(); await page.waitForFunction(()=>window.quietFx.saves.length===2);
      state=await snapshot(); assert.equal(state.hours.lunch.enabled,false); assert.equal(state.hours.night.enabled,true);
      console.log('VULNERABLE reproduced',entry,width,colorScheme,'first lunch=true; second lunch=false/night=true'); return;
    }
    assert.match(await quiet.locator('summary').innerText(),/状态未知/);
    for(const input of await quiet.locator('input').all()) assert.ok(await input.isDisabled());
    for(const control of await quiet.locator('.pause button').all()) assert.ok(await control.isDisabled());
    await night.dispatchEvent('change'); await quiet.getByRole('button',{name:'30 分钟',exact:true}).dispatchEvent('click');
    assert.equal((await snapshot()).saves.length,1);
    if(process.env.TODO_SHOTS) await page.screenshot({path:`${process.env.TODO_SHOTS}/${entry}-${width}-${colorScheme}-unknown.png`});
    let oldReads=(await snapshot()).reads.length;
    await retry.click(); await page.waitForFunction(count=>window.quietFx.reads.length>count,oldReads); await readAlert.waitFor();
    assert.equal((await snapshot()).saves.length,1);
    await page.evaluate(()=>window.quietFx.failRead=false);
    await retry.click(); await page.waitForFunction(()=>document.querySelector('input[aria-label="午休免打扰"]:enabled'));
    await readAlert.waitFor({state:'detached'}); assert.ok(await lunch.isChecked());
    if(colorScheme==='dark') await quiet.getByText('模拟提交回执丢失',{exact:true}).waitFor();
    await night.click(); await page.waitForFunction(()=>window.quietFx.saves.length===2 && document.querySelector('input[aria-label="夜间免打扰"]:enabled'));
    state=await snapshot(); assert.equal(state.hours.lunch.enabled,true); assert.equal(state.hours.night.enabled,true);
    await quiet.getByRole('button',{name:'30 分钟',exact:true}).click(); await quiet.getByRole('button',{name:'结束临时免打扰'}).waitFor();
    await quiet.getByRole('button',{name:'结束临时免打扰'}).click(); await quiet.getByRole('button',{name:'30 分钟',exact:true}).waitFor();
    state=await snapshot(); assert.equal(state.saves.length,4); assert.equal(state.saves[2].pauseMinutes,30); assert.equal(state.saves[3].pauseMinutes,0); assert.equal(state.hours.pauseUntil,null); assert.equal(state.hours.lunch.enabled,true); assert.equal(state.hours.night.enabled,true);
    if (entry === 'settings') {
      // Reopening the panel must not supersede the pending post-save read.
      await page.evaluate(() => { window.quietFx.holdConfirmation = true; });
      await lunch.click();
      await page.waitForFunction(() => !!window.quietFx.releaseConfirmation);
      const readCount = (await snapshot()).reads.length;
      for (const open of [false, true]) {
        await quiet.evaluate((panel, open) => new Promise(resolve => {
          panel.addEventListener('toggle', () => resolve(), { once: true });
          panel.open = open;
        }), open);
      }
      assert.equal((await snapshot()).reads.length, readCount, 'reopen interrupted the save confirmation');
      assert.ok(await night.isDisabled());
      await page.evaluate(() => window.quietFx.releaseConfirmation());
      await page.waitForFunction(() => document.querySelector('input[aria-label="夜间免打扰"]:enabled'));
      assert.equal(await lunch.isChecked(), false);
      await night.click();
      await page.waitForFunction(() => window.quietFx.saves.length === 6);
      assert.equal((await snapshot()).hours.lunch.enabled, false);
    }
    if(entry==='center'){
      await page.evaluate(()=>{window.quietFx.failRead=true;window.dispatchEvent(new Event('focus'));});
      await readAlert.waitFor(); assert.ok(await lunch.isDisabled()); assert.equal((await snapshot()).saves.length,4);
      await page.evaluate(()=>window.quietFx.failRead=false); await retry.click(); await readAlert.waitFor({state:'detached'});
      await page.evaluate(()=>{window.quietFx.holdListing=true;window.dispatchEvent(new Event('focus'));});
      await page.waitForFunction(()=>typeof window.quietFx.releaseListing==='function');
      await page.evaluate(()=>window.quietFx.holdSave=true); await lunch.click();
      await page.waitForFunction(()=>typeof window.quietFx.releaseSave==='function');
      await page.evaluate(()=>window.quietFx.releaseListing());
      assert.ok(await night.isDisabled());
      await page.evaluate(()=>window.quietFx.releaseSave());
      await page.waitForFunction(()=>window.quietFx.saves.length===5&&document.querySelector('input[aria-label="午休免打扰"]:enabled'));
      assert.equal(await lunch.isChecked(),false); assert.equal(await night.isChecked(),true);
    }
    assert.deepEqual(errors,[]);
    if(process.env.TODO_SHOTS) await page.screenshot({path:`${process.env.TODO_SHOTS}/${entry}-${width}-${colorScheme}-recovered.png`});
    console.log('PASS',entry,width,colorScheme,'read failure blocks writes; recovery preserves periods, pause single writes, parent refresh guarded');
  } finally {await page.close();}
}
try {
  await server.listen();
  browser=await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{})});
  for(const entry of ['settings','center']) for(const width of [320,540]) for(const theme of ['light','dark']) await check(entry,width,theme);
} finally {await browser?.close();await server.close();}
