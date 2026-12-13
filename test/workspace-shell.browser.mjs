import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

test('Paper and native composer controls work in the built shell',
  { timeout: 12_000 }, async t => {
  const url = await serveBrowserEntry(t, { offline: false });
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  t.after(() => b.close());
  const page = await b.newPage({
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const selector = page.locator('#model-switch');
  const lens = page.locator('#model-activity');
  await lens.waitFor({state:'visible'});
  assert.equal(await lens.getAttribute('data-phase'), 'idle');
  assert.ok((await lens.boundingBox()).width > 300);
  await selector.click();
  assert.ok(await page.locator('#settings-dialog').isVisible());
  assert.ok(await page.locator('#model-settings').getAttribute('open') !== null);
  await page.keyboard.press('Escape');
  await page.locator('#model-switch:focus').waitFor();
  const paper = page.getByRole('button',{ name: 'Paper theme' });
  const theme = () =>
    page.evaluate(() => document.documentElement.dataset.lwSurface);
  const meta = page.locator('meta[name=theme-color]');
  assert.equal(await paper.getAttribute('aria-pressed'),'false');
  await paper.press('Enter');
  assert.equal(await theme(),'paper');
  assert.equal(await meta.getAttribute('content'),'#f2ecdd');
  assert.equal(await paper.getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(
    () => localStorage.getItem('k2-paper'),
  ), '1');
  await page.reload();
  assert.equal(await theme(),'paper');
  assert.equal(await paper.getAttribute('aria-pressed'),'true');
  assert.equal(await meta.getAttribute('content'),'#f2ecdd');
  await page.getByRole('button',{ name: 'Debug a failure' }).click();
  assert.match(await page.locator('#prompt').inputValue(),/Help me debug/);
  assert.equal(await page.locator('#prompt').evaluate(node =>
    node === document.activeElement &&
    node.selectionStart === node.value.length), true);
  await page.setViewportSize({ width: 1280, height: 820 });
  await paper.press('Space');
  assert.equal(await theme(),'ink');
  assert.equal(await meta.getAttribute('content'),'#000000');
  assert.equal(await paper.getAttribute('aria-pressed'),'false');
  assert.deepEqual(errors,[]);
});

test('switching and tuning glass preserves chat input and respects motion',
  {timeout: 18000}, async t=>{
    const url=await serveBrowserEntry(t,{offline:false});
    const browser=await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args:['--no-sandbox'],
    });
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:320,height:680},
      serviceWorkers:'block',reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url+'#glass=undertow');
    const picker=page.locator('lw-model-glass');
    const lens=page.locator('#model-activity');
    const prompt=page.locator('#prompt');
    await picker.locator('input[value=undertow]:checked').waitFor();
    await prompt.fill('Draft');
    const images=new Set();
    for(const name of ['undertow','echo','eclipse','original']) {
      await picker.locator('input[value='+name+']').check();
      await page.evaluate(()=>new Promise(resolve=>
        requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.ok(await lens.isVisible());
      images.add(await lens.evaluate(c=>c.toDataURL()));
    }
    assert.equal(images.size,4);
    await picker.locator('input[value=original]').press('ArrowRight');
    await picker.locator('input[value=undertow]:checked').waitFor();
    await picker.getByRole('button',{name:'Tune glass'}).click();
    const boost=picker.getByRole('group',{name:'Overdrive'});
    const option=name=>boost.getByRole('button',{name,exact:true});
    const pressed=name=>option(name).getAttribute('aria-pressed');
    await option('All').click();
    for(const name of ['Motion','Color','Glass','All']) {
      assert.equal(await pressed(name),'true');
    }
    const render=async()=>{
      await page.evaluate(()=>new Promise(resolve=>
        requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.ok(await lens.isVisible());
      return lens.evaluate(c=>c.toDataURL());
    };
    const combined=await render();
    assert.equal(await render(),combined);
    await option('Motion').press('Space');
    assert.equal(await pressed('All'),'false');
    assert.equal(await pressed('Glass'),'true');
    assert.notEqual(await render(),combined);
    await picker.getByText('Reset',{exact:true}).click();
    for(const name of ['Motion','Color','Glass']) {
      assert.equal(await pressed(name),'false');
    }
    await option('Color').click();
    await picker.getByRole('slider',{name:'bloom'}).press('Home');
    await picker.getByText('Preview reply').click();
    await picker.getByText('Stop preview').waitFor();
    assert.equal(await lens.getAttribute('data-phase'),'idle');
    assert.equal(await prompt.inputValue(),'Draft');
    await picker.getByText('Stop preview').click();
    assert.equal(await page.evaluate(()=>document.body.scrollWidth),320);
    await page.goto(url+'#glass=echo');
    await picker.locator('input[value=echo]:checked').waitFor();
    await page.reload();
    await picker.getByRole('button',{name:'Tune glass'}).click();
    assert.equal(await picker.getByRole('slider',{name:'bloom'}).inputValue(),'0');
    assert.equal(await pressed('Color'),'true');
    assert.deepEqual(errors,[]);
  });
