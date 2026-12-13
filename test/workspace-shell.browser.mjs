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
