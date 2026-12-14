import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

test('restored and live chat surfaces', async t => {
  const url = await serveBrowserEntry(t);
  const browser = await chromium.launch({ args: ['--no-sandbox'],
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  t.after(() => browser.close());
  for (const width of [390, 1366]) for (const paper of [false, true]) {
    await t.test(`${width} ${paper ? 'Paper' : 'Dark'}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      t.after(() => page.close());
      await page.addInitScript(() => {
        localStorage.setItem('k2-horizon-chat-v1', JSON.stringify([
          { role: 'user', content: 'Earlier question' },
          { role: 'assistant', content: 'A line of older text.\n'.repeat(70) },
        ]));
        localStorage.setItem('k2-horizon-model-v1', JSON.stringify({
          model: '0.9B/1B-Q4_K_M', backend: 'cpu',
        }));
        // Fail only the initial lookup. Retry uses the actual fixture worker.
        navigator.serviceWorker.getRegistration = async function () {
          delete this.getRegistration;
          throw new Error('Offline fixture interrupted');
        };
        window.streamChat = async ({ onData }) => {
          const send = content => onData({ choices: [{ delta: { content } }] });
          send('Streaming');
          await new Promise(resolve => { window.resumeFixture = resolve; });
          send(' finished.');
        };
      });
      await page.goto(url);
      if (paper) await page.locator('#theme-toggle').click();
      await page.locator('#app-notices #offline-retry').click();
      await page.locator('#app-status #offline-status[data-state=ready]')
        .waitFor({ state: 'attached' });
      assert.equal(await page.locator('#app-notices').innerText(), '');
      const history = page.locator('.history');
      if (width === 390) assert.ok(await history.evaluate(node => {
        const label = node.querySelector('article:last-child .message-label');
        const top = node.getBoundingClientRect().top + node.clientTop;
        return node.scrollTop > 0 &&
          Math.abs(label.getBoundingClientRect().top - top) <= 1;
      }));
      const prompt = page.locator('#prompt');
      const rail = page.locator('lw-press .rim');
      const weight = () => rail.evaluate(el =>
        getComputedStyle(el, '::after').height);
      assert.equal(await weight(), '1px');
      await prompt.focus();
      await prompt.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert.ok(await prompt.evaluate(n => n.matches(':focus-visible')));
      assert.equal(await weight(), '2px');
      await prompt.fill('Continue');
      await prompt.press('Control+Enter');
      await page.locator('#output').filter({ hasText: 'Streaming' }).waitFor();
      const anchor = await history.evaluate(n => {
        n.scrollTop -= 40;
        return n.scrollTop;
      });
      await page.evaluate(() => window.resumeFixture());
      await page.locator('article').filter({ hasText: 'Streaming finished.' })
        .waitFor();
      assert.equal(await history.evaluate(n => n.scrollTop), anchor);
    });
  }
});
