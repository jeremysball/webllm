import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

test('Chat keeps streamed thinking with the answer and retains partial text on Stop', { timeout: 12_000 }, async t => {
  const url = await serveBrowserEntry(t, { offline: false });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 320, height: 844 } });
  const failures = [];
  page.on('pageerror', err => failures.push(err.message));
  await page.addInitScript(() => {
    localStorage.setItem('k2-horizon-model-v1', JSON.stringify({
      model: '0.9B/1B-Q4_K_M', backend: 'cpu',
    }));
    window.streamChat = async ({ messages, abortSignal, onData }) => {
      const last = messages.at(-1).content;
      const send = (delta, finish_reason) => onData({ choices: [{ delta, finish_reason }] });
      if (last === 'fail fixture') throw new Error('Synthetic model error');
      if (last === 'follow-up fixture') return send({ content: 'Answer only.' }, 'stop');
      if (last === 'stop fixture') {
        send({ content: 'Partial answer.' });
        await new Promise(resolve => abortSignal.addEventListener('abort', resolve, { once: true }));
        abortSignal.throwIfAborted();
      }
      send({ reasoning_content: 'Choose a local fixture. ' });
      send({ reasoning_content: '<script>fake()</script>' });
      await new Promise(resolve => { window.finishFixture = resolve; });
      send({ reasoning_content: ' Then write the answer.' });
      send({ content: 'Fixture done.' }, 'stop');
    };
  });
  await page.goto(url+'#glass=echo');
  await page.getByRole('button',{name:'Tune glass'}).click();
  await page.getByText('Preview reply').click();
  const prompt = page.locator('#prompt');
  const activity = page.locator('#generation-activity');
  async function submit(text) { await prompt.fill(text); await prompt.press('Control+Enter'); }
  await submit('start fixture');
  const thinking = page.locator('#chat-form .turn-thinking');
  await thinking.waitFor({state:'visible'});
  const glass = page.locator('#model-activity');
  assert.equal(await glass.getAttribute('data-phase'), 'generating');
  assert.equal(await page.getByText('Stop preview').count(),0);
  assert.ok((await glass.boundingBox()).width <= 60);
  assert.ok(await page.locator('#chat-form #status').isVisible());
  assert.ok(await page.locator('#generation-metrics').isHidden());
  const thinkingSummary = thinking.locator('summary');
  await prompt.focus();
  assert.ok(await prompt.evaluate(node => getComputedStyle(node.form).borderColor === getComputedStyle(node).caretColor));
  await prompt.press('Tab');
  assert.ok(await thinkingSummary.evaluate(node => node === document.activeElement && node.matches(':focus-visible')));
  async function verifyThinkingFocus() {
    assert.ok(await thinkingSummary.evaluate(node => {
      const style = getComputedStyle(node);
      const form = node.closest('form');
      return style.outlineStyle === 'solid' && style.outlineColor === getComputedStyle(form).color
        && getComputedStyle(form).borderColor !== getComputedStyle(form.querySelector('textarea')).caretColor;
    }));
  }
  await verifyThinkingFocus();
  await thinkingSummary.press('Enter');
  assert.equal(await thinking.evaluate(node => node.open), true);
  await thinking.locator('pre').filter({hasText:'<script>fake()</script>'}).waitFor({timeout:3000});
  assert.match(await thinking.innerText(), /Choose a local fixture\. <script>fake\(\)<\/script>/);
  if (process.env.CAPTURE_DIR) await page.locator('.chat').screenshot({path:process.env.CAPTURE_DIR + '/thinking-composer-320.png'});
  // Change only the surface token, so the keyboard-focused state survives comparison.
  await page.evaluate(() => { document.documentElement.dataset.lwSurface = 'paper'; });
  await verifyThinkingFocus();
  if (process.env.CAPTURE_DIR) await page.locator('.chat').screenshot({path:process.env.CAPTURE_DIR + '/thinking-composer-paper-320.png'});
  await page.evaluate(() => { delete document.documentElement.dataset.lwSurface; });
  await page.evaluate(() => window.finishFixture());
  await page.getByText('Fixture done.', { exact: true }).waitFor();
  const completed = page.locator('#conversation .message--assistant .turn-thinking');
  assert.ok(await completed.locator('summary').evaluate(node => node === document.activeElement));
  assert.equal(await activity.evaluate(node => node.open), false);
  const mainSummary = activity.locator(':scope>summary');
  await mainSummary.focus();
  await mainSummary.press('Enter');
  assert.equal(await activity.evaluate(node => node.open), true);
  assert.ok(await page.locator('#generation-metrics').isVisible());
  const rows = activity.locator('details.generation-detail');
  for (const row of await rows.all()) await row.locator('summary').click();
  const logs = await activity.innerText();
  assert.ok(!logs.includes('Choose a local fixture'));
  assert.equal(await completed.count(), 1);
  assert.equal(await completed.evaluate(node => node.open), true);
  assert.match(await completed.innerText(), /Then write the answer/);
  assert.equal(await completed.locator('script').count(), 0);
  assert.equal(await page.locator('.message--user .message-label').innerText(), 'You');
  assert.match(await page.locator('.message--assistant .message-label').innerText(), /^Model · /);
  assert.doesNotMatch(logs, /Tool call|Tool result|tool_calls/);
  assert.equal((logs.match(/Model stop · stop/g) ?? []).length, 1);
  assert.equal(await activity.locator('script').count(), 0);
  assert.ok(!(await page.evaluate(() => localStorage.getItem('k2-horizon-chat-v1'))).includes('Choose a local fixture'));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.CAPTURE_DIR) {
    await writeFile(process.env.CAPTURE_DIR + '/fixture-log.txt', logs, {mode:0o600});
    await activity.locator('ol').evaluate(node => node.scrollTop = 0);
    await activity.evaluate(node => node.scrollIntoView({block:'start'}));
    await page.screenshot({ path: process.env.CAPTURE_DIR + '/generation-320.png' });
    await page.setViewportSize({width: 1366, height: 900});
    await page.locator('.chat').screenshot({path:process.env.CAPTURE_DIR + '/thinking-completed-desktop.png'});
    await activity.locator('ol').evaluate(node => node.scrollTop = 0);
    await activity.evaluate(node => node.scrollIntoView({block:'start'}));
    await page.screenshot({ path: process.env.CAPTURE_DIR + '/generation-desktop.png' });
  }
  await submit('follow-up fixture');
  await page.waitForFunction(() => document.querySelector('#conversation article:last-child').textContent.includes('Answer only.'));
  assert.equal(await page.locator('#conversation article:last-child .turn-thinking').count(), 0);
  assert.equal(await page.locator('#conversation .turn-thinking').count(), 1);
  assert.equal(await page.locator('#chat-form .turn-thinking').isVisible(), false);
  await submit('stop fixture');
  await page.locator('#output').filter({ hasText: 'Partial answer.' }).waitFor();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByText('Stopped.', { exact: true }).waitFor();
  assert.ok(await page.locator('#conversation').getByText('Partial answer.', { exact: true }).isVisible());
  assert.equal(await glass.getAttribute('data-phase'), 'idle');
  await page.locator('#new-chat').click();
  assert.ok((await glass.boundingBox()).width > 260);
  assert.equal(await activity.isHidden(), true);
  await submit('fail fixture');
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Synthetic model error');
  assert.match(await activity.textContent(), /Error[\s\S]*Synthetic model error/);
  assert.ok(!(await activity.textContent()).includes('Choose a local fixture'));
  assert.deepEqual(failures, []);
});
