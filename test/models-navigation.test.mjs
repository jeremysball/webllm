import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openSettings, closeSettings } from './helpers/settings.mjs';

test('Settings lives behind Menu and preserves focus, notices, draft, and Terminal',
  {timeout:30000}, async t => {
    const server = spawn(process.execPath, ['server.mjs'], {
      env:{...process.env,PORT:'0'},
    });
    t.after(() => server.kill());
    const [address] = await once(server.stdout, 'data');
    const origin = 'http://' + String(address).match(/127\.0\.0\.1:\d+/)[0];
    const browser = await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args:['--no-sandbox'],
    });
    t.after(() => browser.close());
    for (const [path,width] of [
      ['/wllama/latest',390], ['/wllama/',1366],
      ['/wllama/#model-settings',390],
    ]) {
      const mobile = width === 390;
      const page = await browser.newPage({
        viewport:{width,height:844}, serviceWorkers:'block',
        hasTouch:mobile, isMobile:mobile,
      });
      const paper = path.includes('#');
      if (paper) {
        await page.addInitScript(() => localStorage.setItem('k2-paper','1'));
      }
      await page.goto(origin + path);
      const dialog = page.locator('#settings-dialog');
      if (path.endsWith('#model-settings')) {
        await dialog.waitFor();
        await closeSettings(page);
      }
      assert.equal(await dialog.isVisible(),false);
      assert.equal(await page.locator('#model-settings').isVisible(),false);
      const prompt = page.locator('#prompt');
      await prompt.fill('Unsaved test draft');
      await page.locator('#terminal-tab').click();
      const menu = page.locator('webllm-settings-menu summary');
      if (mobile) {
        await menu.tap();
        await page.locator('#models-control').tap();
      } else {
        await menu.press('Enter');
        await page.locator('#models-control').press('Enter');
      }
      await dialog.waitFor();
      assert.ok(await dialog.evaluate(node => node.matches(':modal')));
      assert.ok(await page.locator('#settings-title').evaluate(
        node => node === document.activeElement));
      assert.ok(await page.locator('#backend').isVisible());
      assert.ok(await page.locator('#settings-app-notices #app-notices').count());
      assert.ok(await page.locator('#settings-prepare-feedback #stop-preparing').count());
      const close = page.locator('#settings-close');
      await close.focus();
      await page.keyboard.press('Shift+Tab');
      assert.ok(await dialog.evaluate(
        node => node.contains(document.activeElement) &&
          document.activeElement.id !== 'settings-close'));
      await page.keyboard.press('Tab');
      assert.ok(await close.evaluate(node => node === document.activeElement));
      assert.ok(await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth));
      if (process.env.CAPTURE_DIR) {
        await dialog.screenshot({
          path:process.env.CAPTURE_DIR + '/settings-' + width +
            (paper ? '-paper' : '') + '.png',
        });
      }
      await closeSettings(page);
      assert.ok(await menu.evaluate(node =>
        node.getRootNode().activeElement === node));
      await page.locator('#app-notice-home #app-notices').waitFor({state:'attached'});
      assert.equal(page.url(),origin + path);
      assert.equal(await prompt.inputValue(),'Unsaved test draft');
      assert.equal(await page.locator('#terminal-panel').isVisible(),true);
      await openSettings(page);
      await close.click();
      await dialog.waitFor({state:'hidden'});
      await page.close();
    }
  });
