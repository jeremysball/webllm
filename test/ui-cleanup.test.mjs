import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {serveBrowserEntry} from './helpers/browser-entry.mjs';
import {openSettings, closeSettings} from './helpers/settings.mjs';

async function setup(t, options) {
  const url = await serveBrowserEntry(t, {offline: false});
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage(options);
  page.setDefaultTimeout(3000);
  await page.goto(url);
  await page.locator('#model-name').filter({hasText: /K2/}).waitFor();
  return page;
}

test('Tabrun returns to Chat by keyboard without losing the draft or reloading', async t => {
  const page = await setup(t);
  const prompt = page.locator('#prompt');
  await prompt.fill('Keep this draft');
  await page.locator('#terminal-tab').click();
  assert.equal(await page.locator('#chat-heading').textContent(), 'Terminal');
  const brand = page.getByRole('link', {name: 'Tabrun', exact: true});
  assert.equal(await brand.count(), 1);
  await brand.press('Enter');
  assert.equal(await page.locator('#chat-heading').textContent(), 'Chat');
  assert.equal(await prompt.inputValue(), 'Keep this draft');
});

test('keyboard and double-click expand the orb and exit restores focus', async t => {
  const page = await setup(t);
  const canvas = page.locator('#model-activity');
  const screen = page.getByRole('dialog', {name: 'Model activity'});
  await canvas.dblclick();
  assert.equal(await screen.isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await screen.isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'model-switch');
  await page.locator('#model-switch').press('Shift+Enter');
  assert.equal(await screen.isVisible(), true);
  await screen.click();
  assert.equal(await screen.isVisible(), false);
});

test('single orb click opens Settings; reduced-motion fallback redraws after resize', async t => {
  const page = await setup(t, {
    viewport: {width:820,height:640}, deviceScaleFactor:1.5, reducedMotion:'reduce',
  });
  await page.locator('#model-activity').click();
  await page.getByRole('dialog', {name:'Settings',exact:true}).waitFor();
  await closeSettings(page);
  await page.evaluate(() => { document.documentElement.requestFullscreen = undefined; });
  await page.locator('#model-switch').press('Shift+Enter');
  const stage = page.locator('#orb-fullscreen');
  await stage.waitFor();
  await page.setViewportSize({width:640,height:820});
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#orb-fullscreen canvas');
    return canvas.width === 960 && canvas.height === 1230;
  });
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  await stage.getByRole('button').press('Enter');
  await stage.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => document.activeElement.id), 'model-switch');
});

test('the top receipt fades after five seconds without hiding focused details or a newer receipt', async t => {
  const page = await setup(t, {reducedMotion: 'reduce'});
  const top = page.locator('#prepare-feedback-home');
  await page.clock.install();
  assert.equal(await top.locator('#prepare-feedback').isVisible(), false);
  const chatY = await page.locator('.chat').evaluate(node => node.getBoundingClientRect().top);
  await openSettings(page);
  await page.locator('#prepare-model').click();
  await page.locator('#prepare-status[data-receipt=done]').waitFor();
  await closeSettings(page);
  assert.equal(await top.locator('#prepare-feedback').isVisible(), true);
  assert.equal(await page.locator('.chat').evaluate(node => node.getBoundingClientRect().top), chatY);
  await page.clock.fastForward(4000);
  await openSettings(page);
  await page.locator('#prepare-model').click();
  await page.locator('#prepare-status[data-receipt=done]').waitFor();
  await closeSettings(page);
  await page.clock.fastForward(1200);
  const receipt = top.locator('#prepare-feedback');
  assert.equal(await receipt.isVisible(), true, 'old timer cannot hide new receipt');
  const details = receipt.locator('summary');
  await details.press('Enter');
  await page.clock.fastForward(5000);
  assert.equal(await receipt.isVisible(), true, 'expanded and focused');
  await page.locator('#chat-link').focus();
  assert.equal(await receipt.isVisible(), true, 'expanded without focus');
  await details.press('Enter');
  assert.equal(await receipt.isVisible(), true, 'focused without expansion');
  await page.locator('#chat-link').focus();
  await receipt.waitFor({state: 'hidden'});
  await openSettings(page);
  assert.equal(await page.locator('#prepare-status[data-receipt=done]').isVisible(), true);
});

for (const mobile of [false, true]) for (const paper of [false, true]) {
  test(`orb keeps streaming: ${mobile ? 'mobile' : 'desktop'} / ${paper ? 'paper' : 'dark'}`, async t => {
    const page = await setup(t, {
      viewport: mobile ? {width:390,height:844} : {width:1280,height:900},
      deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile,
    });
    if (paper) await page.getByRole('button', {name:'Paper theme'}).click();
    const canvas = page.locator('#model-activity');
    const stage = page.locator('#orb-fullscreen');
    const close = stage.getByRole('button', {name:'Exit fullscreen'});
    const name = `${mobile ? 'mobile' : 'desktop'}-${paper ? 'paper' : 'dark'}`;
    const capture = async suffix => {
      if (process.env.CAPTURE_DIR) await page.screenshot({path: `${process.env.CAPTURE_DIR}/${name}-${suffix}.png`});
    };
    await capture('chat');
    // A small controlled stream, not a hardware inference benchmark.
    await page.evaluate(() => {
      window.streamChat = async ({onData}) => {
        onData({choices:[{delta:{content:'Still streaming '}}]});
        const interval = setInterval(() => onData({choices:[{delta:{content:'.'}}]}), 45);
        await new Promise(resolve => { window.endStream = resolve; });
        clearInterval(interval);
        onData({choices:[{delta:{content:' finished'},finish_reason:'stop'}]});
      };
    });
    await page.locator('#prompt').fill('Keep going in fullscreen');
    await page.getByRole('button', {name:'Send',exact:true}).click();
    await page.waitForFunction(() => !!window.endStream);
    assert.match(await page.locator('#output').textContent(), /Still streaming/);
    if (mobile) {
      const cdp = await page.context().newCDPSession(page);
      const box = await canvas.boundingBox();
      const point = {x:Math.round(box.x + box.width / 2), y:Math.round(box.y + box.height / 2)};
      const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', {type,touchPoints});
      await send('touchStart', [point]);
      await send('touchMove', [{...point,x:point.x + 18}]);
      await page.waitForTimeout(550);
      assert.equal(await stage.isVisible(), false);
      await send('touchEnd', []);
      await send('touchStart', [point]);
      await send('touchCancel', []);
      await page.waitForTimeout(550);
      assert.equal(await stage.isVisible(), false);
      await send('touchStart', [point]);
      await stage.waitFor();
      await send('touchEnd', []);
      assert.equal(await stage.isVisible(), true);
    } else {
      await canvas.dblclick();
      await stage.waitFor();
    }
    const frames = await page.evaluate(async () => {
      const canvas = document.querySelector('#orb-fullscreen canvas');
      const deltas = [];
      let prior = await new Promise(resolve => requestAnimationFrame(resolve));
      for (let i = 0; i < 60; i++) {
        const next = await new Promise(resolve => requestAnimationFrame(resolve));
        deltas.push(next - prior);
        prior = next;
      }
      return {deltas, dpr:devicePixelRatio, bitmap:[canvas.width,canvas.height],
        viewport:[canvas.clientWidth,canvas.clientHeight], native:!!document.fullscreenElement,
        renderer:document.createElement('canvas').getContext('webgl')?.getParameter(7937)};
    });
    assert.deepEqual(frames.bitmap, frames.viewport.map(dimension => dimension * frames.dpr));
    assert.equal(await page.locator('#model-activity').getAttribute('data-phase'), 'generating');
    await capture('orb');
    if (process.env.CAPTURE_DIR) {
      await writeFile(`${process.env.CAPTURE_DIR}/${name}-frames.json`, JSON.stringify(frames));
    }
    if (mobile) await close.tap();
    else if (frames.native) await page.evaluate(() => document.exitFullscreen());
    else await page.keyboard.press('Escape');
    await stage.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(() => document.activeElement.id), 'model-switch');
    await page.getByRole('link', {name:'Tabrun',exact:true}).press('Enter');
    await page.evaluate(() => window.endStream());
    await page.getByText(/Still streaming .*finished/).waitFor();
  });
}
