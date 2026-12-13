import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

test('pressure, first token and stop follow the same chat turn', async t => {
  const url = await serveBrowserEntry(t, {offline:false});
  const browser = await chromium.launch({args:['--no-sandbox'],
    executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},
    serviceWorkers:'block'});
  await page.addInitScript(()=>{
    localStorage.setItem('k2-horizon-model-v1', JSON.stringify({
      model:'0.9B/1B-Q4_K_M', backend:'cpu',
    }));
    window.streamChat = async ({abortSignal,onData})=>{
      await new Promise(resolve=>{ window.writeFirst=resolve; });
      onData({choices:[{delta:{content:'The tide is turning.'}}]});
      await new Promise(resolve=>abortSignal.addEventListener('abort',resolve));
      abortSignal.throwIfAborted();
    };
  });
  await page.goto(url);
  const field = page.locator('#prompt');
  await field.fill('Show me the tide');
  const send = page.getByRole('button',{name:'Send',exact:true});
  const rect = await send.boundingBox();
  const shot = async name=>{
    if (process.env.PRESS_PROOF) await page.screenshot({
      path:process.env.PRESS_PROOF+name+'.png'});
  };
  await shot('rest');
  assert.ok(rect.height>=44 && rect.width<=64);
  const glass = page.locator('lw-press');
  await page.mouse.move(rect.x+20,rect.y+20);
  await page.mouse.down();
  assert.equal(await glass.getAttribute('data-state'),'pressure');
  await shot('pressure');
  await page.mouse.up();
  await page.waitForFunction(()=>!!window.writeFirst);
  await page.locator("lw-press[data-state=waiting]").waitFor();
  assert.equal(await glass.getAttribute('data-state'),'waiting');
  await page.evaluate(()=>window.writeFirst());
  await page.locator('#output').filter({hasText:'tide'}).waitFor();
  assert.equal(await glass.getAttribute('data-state'),'streaming');
  if (process.env.PRESS_PROOF) await page.waitForTimeout(365);
  await shot('spark');
  await page.locator('#stop-chat').click();
  await send.waitFor();
  assert.equal(await glass.getAttribute('data-state'),'rest');
  await field.fill('several lines of input '.repeat(60));
  const size = await field.boundingBox();
  assert.ok(size.height>70 && size.height<=330);
});
