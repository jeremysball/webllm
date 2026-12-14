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
  const press = page.locator('lw-press');
  const markColor = press.locator('.mark:not(.split)');
  const stressColor = press.locator('.stress path');
  assert.equal(await press.locator('.mark').count(), 3);
  await page.emulateMedia({reducedMotion:'reduce'});
  for (const [draft, facet, color] of [
    ['', 'silver', 'rgb(222, 222, 222)'], ['  ', 'silver', 'rgb(222, 222, 222)'],
    ['Ready', 'ember', 'rgb(255, 101, 155)'], ['', 'silver', 'rgb(222, 222, 222)'],
  ]) {
    await field.fill(draft);
    assert.equal(await press.getAttribute('data-facet'), facet);
    assert.equal(await stressColor.first()
      .evaluate(el=>getComputedStyle(el).stroke), color);
    assert.equal(await markColor
      .evaluate(el=>getComputedStyle(el).stroke), 'rgb(255, 246, 231)');
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  await field.fill('Show me the tide');
  const send = page.getByRole('button',{name:'Send',exact:true});
  const rect = await send.boundingBox();
  const shot = async name=>{
    if (process.env.PRESS_PROOF) await page.screenshot({
      path:process.env.PRESS_PROOF+name+'.png'});
  };
  await shot('rest');
  assert.equal(rect.height,44);
  assert.equal(rect.width,44);
  const mark = await page.locator('lw-press .mark:not(.split)').boundingBox();
  assert.ok(mark.width <= 18 && mark.height <= 18);
  assert.equal(await send.getAttribute('title'),'Send');
  const glass = page.locator('lw-press');
  await page.mouse.move(rect.x+20,rect.y+20);
  await page.mouse.down();
  assert.equal(await glass.getAttribute('data-state'),'pressure');
  const key = glass.locator('.key');
  assert.ok(await key.evaluate(el=>el.classList.contains('loaded')));
  await page.mouse.move(rect.x+39,rect.y+31);
  assert.ok(await key.evaluate(el=>parseFloat(el.style.getPropertyValue('--x'))>0));
  await page.mouse.move(rect.x-60,rect.y+20);
  await page.mouse.up();
  assert.equal(await glass.getAttribute('data-state'),'rest');
  assert.equal(await field.inputValue(),'Show me the tide');
  assert.equal(await page.evaluate(()=>!!window.writeFirst),false);
  await page.mouse.move(rect.x+20,rect.y+20);
  await page.mouse.down();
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
  const stopVisible = await page.evaluate(() => {
    const press = document.querySelector('lw-press');
    const icon = press.shadowRoot.querySelector('.stop');
    const before = getComputedStyle(icon).display;
    // A late frame can leave the live bitmap empty at completion.
    document.querySelector('#arrival-trace').width = 288;
    document.querySelector('#stop-chat').click();
    return [before, getComputedStyle(icon).display];
  });
  assert.deepEqual(stopVisible, ['block', 'none']);
  await send.waitFor();
  const printed = page.locator('.message--assistant .arrival-trace').last();
  assert.ok(await printed.evaluate(c =>
    c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(v=>v)
  ));
  assert.equal(await glass.getAttribute('data-state'),'rest');
  await field.fill('several lines of input '.repeat(60));
  const size = await field.boundingBox();
  assert.ok(size.height>70 && size.height<=330);
  await field.fill('Again');
  await page.waitForFunction(()=>document.querySelector('#prompt').offsetHeight<70);
  await page.emulateMedia({reducedMotion:'reduce'});
  await send.focus();
  await page.keyboard.down('Space');
  assert.equal(await key.evaluate(el=>getComputedStyle(el).transform),'none');
  await field.focus();
  await page.keyboard.up('Space');
  assert.equal(await glass.getAttribute('data-state'),'rest');
});
