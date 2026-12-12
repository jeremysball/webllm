import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import {
  readOffhandFont, saveOffhandFont,
} from '../public/components/offhand-font-pref.ts';
import { readReadingFont } from '../public/components/reading-font-pref.ts';
import { openSettings } from './helpers/settings.mjs';

const key = 'webllm-offhand-font';

test('Offhand restores only the exact opt-in, independently of Public Sans',
  t => {
    const storage = new Map([['webllm-reading-font', 'public-sans']]);
    t.mock.getter(globalThis, 'localStorage', () => ({
      getItem: name => storage.get(name) ?? null,
      setItem: (name, value) => storage.set(name, value),
    }));
    assert.equal(readOffhandFont(), 'regular');
    saveOffhandFont('small-hint');
    assert.equal(storage.get(key), 'small-hint');
    assert.equal(readOffhandFont(), 'small-hint');
    assert.equal(readReadingFont(), 'public-sans');
    storage.set(key, 'small-stem');
    assert.equal(readOffhandFont(), 'regular');
    saveOffhandFont('small-hint');
    saveOffhandFont('regular');
    assert.equal(storage.get(key), 'regular');
    assert.equal(readOffhandFont(), 'regular');
  });

test('Offhand opts in by keyboard with the origin offline',
  { timeout: 30_000 }, async t => {
    const server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, PORT: '0' },
    });
    t.after(() => server.kill());
    const [address] = await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(([code]) => {
        throw new Error(`Fixture server exited before listening: ${code}`);
      }),
    ]);
    const host = String(address).match(/127\.0\.0\.1:\d+/)[0];
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    await page.addInitScript(() => {
      localStorage.setItem('webllm-reading-font', 'public-sans');
    });
    await page.goto(`http://${host}/wllama/`);
    await page.locator('#offline-status').waitFor({state: 'attached'});
    try {
      await page.locator('#offline-status[data-state=ready]').waitFor({
        state: 'attached', timeout: 9_000,
      });
    } catch (error) {
      const offline = await page.locator('#offline-status').textContent();
      const detail = await page.locator('#offline-detail').textContent();
      throw Error(offline + ' ' + detail, {cause: error});
    }
    const showReadingPanel = async () => {
      await openSettings(page);
      await page.locator('#settings-dialog').getByText('Reading font', {
        exact: true,
      }).click();
    };
    await showReadingPanel();

    const group = page.locator('webllm-reading-font');
    const regular = group.getByRole('radio', {
      name: /Offhand Regular v0\.4/, checked: true,
    });
    const hinted = group.getByRole('radio', {
      name: 'Offhand Small Hint v0.1', checked: true,
    });
    const active = page.locator('html[data-offhand-font="small-hint"]');
    const headings = page.locator('#chat-heading, #settings-title, ' +
      '.settings-panel > summary, .offhand-heading-sample');
    const family = locator => locator.evaluateAll(nodes => nodes.map(node =>
      getComputedStyle(node).fontFamily));
    const hintedFaceStatus = () => page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter(face => face.family.replaceAll('"', '') === 'Offhand Small Hint')
        .map(face => face.status);
    });
    await regular.waitFor();
    const baseline = await family(headings);
    assert.ok(baseline.length >= 4);
    for (const value of baseline) assert.match(value, /^"?Offhand"?,/);
    const unaffected = page.locator('html, webllm-reading-font .reading-prose');
    const unaffectedBaseline = await family(unaffected);
    assert.match(unaffectedBaseline[1], /^"?Public Sans"?,/);
    const defaultStatus = await hintedFaceStatus();

    await context.setOffline(true);
    await regular.focus();
    await page.keyboard.press('ArrowRight');
    await hinted.waitFor();
    await active.waitFor({ state: 'attached' });
    const optedIn = await family(headings);
    assert.equal(optedIn.length, baseline.length);
    for (const value of optedIn) {
      assert.match(value, /^"?Offhand Small Hint"?, "?Offhand"?,/);
    }
    assert.deepEqual(await hintedFaceStatus(), ['loaded']);
    assert.deepEqual(defaultStatus, ['unloaded']);
    assert.deepEqual(await family(unaffected), unaffectedBaseline);

    await page.reload();
    await showReadingPanel();
    await hinted.waitFor();
    assert.deepEqual(await family(headings), optedIn);
    assert.deepEqual(await hintedFaceStatus(), ['loaded']);
    assert.deepEqual(await family(unaffected), unaffectedBaseline);

    await hinted.focus();
    await page.keyboard.press('ArrowLeft');
    await regular.waitFor();
    await active.waitFor({ state: 'detached' });
    assert.deepEqual(await family(headings), baseline);
  });
