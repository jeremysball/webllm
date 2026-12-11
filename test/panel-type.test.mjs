import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openSettings } from './helpers/settings.mjs';

test('matching panel headings use the loaded Offhand face on desktop and mobile', {timeout:15000}, async t => {
  const server = spawn(process.execPath, ['server.mjs'], {env:{...process.env, PORT:'0'}});
  t.after(() => server.kill());
  const [address] = await once(server.stdout, 'data');
  const url = 'http://' + String(address).match(/127\.0\.0\.1:\d+/)[0] + '/wllama/';
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({serviceWorkers:'block'});
  await page.goto(url);
  await openSettings(page);
  const panels = page.locator('#settings-dialog');
  const evidence = {};
  for (const width of [390,1366]) {
    await page.setViewportSize({width,height:844});
    const actual = await panels.evaluate(async section => {
      await document.fonts.ready;
      return {
        loaded: [...document.fonts].some(font => font.family === 'Offhand' && font.status === 'loaded'),
        headings:[...section.querySelectorAll('details > summary')].map(node => {
          const computed = getComputedStyle(node);
          return [node.textContent, computed.fontFamily, computed.fontSize, computed.fontWeight, computed.lineHeight];
        }),
      };
    });
    evidence[width] = actual;
    if (process.env.CAPTURE_DIR) {
      await panels.screenshot({path:process.env.CAPTURE_DIR + '/panel-type-' + width + '.png'});
    }
  }
  t.diagnostic(JSON.stringify(evidence));
  for (const actual of Object.values(evidence)) {
    assert.equal(actual.loaded, true);
    assert.deepEqual(actual.headings.map(([label])=>label), [
      'Model settings', 'Terminal packages', 'App status', 'Device diagnostics',
    ]);
    for (const [label,family,size,weight,line] of actual.headings) {
      assert.match(family,/^Offhand\b/,label);
      assert.deepEqual([size,weight,line],actual.headings[0].slice(2),label);
    }
  }
});
