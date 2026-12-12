import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const hostile = '<img src="never-load" onerror="throw 1"> & <script>bad</script>';
const code = '  --flag ' + hostile + '\r\n';

async function fixture(t) {
  const bundle = await build({
    entryPoints: ['public/transcript.js'],
    format: 'iife', globalName: 'transcript', bundle: true, write: false,
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  await page.setContent('<form id="composer-thinking"></form><main></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return page;
}

test('transcript displays literal chat, code, and archived JSON', async t => {
  const page = await fixture(t);
  await page.evaluate(({ hostile, code }) => {
    const { renderMessage } = window.transcript;
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { async writeText(text) {
        window.copies.push(text);
        if (window.copies.length === 2) throw new Error('Clipboard denied');
      } },
    });
    document.querySelector('main').append(
      renderMessage({ role: 'user', content: hostile }),
      renderMessage({ role: 'assistant', author: 'Fixture',
        content: `- ${hostile}\r\n\r\n\`\`\`command-line\r\n${code}\`\`\`` }),
      renderMessage({ role: 'assistant', author: 'Agent', content: 'Plain' }),
      renderMessage({ role: 'edit', proposal: hostile }),
      renderMessage({ role: 'tool', result: { text: hostile } }),
    );
  }, { hostile, code });

  const labels = page.locator('main > article > .message-label');
  assert.deepEqual(await labels.allTextContents(), ['You', 'Model · Fixture',
    'Model']);
  const prose = page.locator('.message-body > .message-prose > .reading-prose');
  assert.deepEqual(await prose.allTextContents(), [hostile,
    `- ${hostile}\r\n\r\n`, 'Plain']);
  assert.equal(await page.locator('figure.code-block figcaption').textContent(),
    'command-line');
  assert.equal(await page.locator('figure.code-block pre > code').textContent(),
    code);

  const archives = page.locator('main > details.message-archive');
  assert.deepEqual(await archives.locator('summary').allTextContents(), [
    'Earlier edit proposal', 'Earlier tool result',
  ]);
  assert.deepEqual(await archives.locator('pre').allTextContents(), [
    JSON.stringify({ proposal: hostile }, null, 2),
    JSON.stringify({ result: { text: hostile } }, null, 2),
  ]);
  assert.equal(await page.locator('main img, main script').count(), 0);
  assert.match(await prose.first().innerHTML(), /&lt;img[^>]+&gt; &amp;/);

  const before = await page.evaluate(() => window.copies.slice());
  const copy = page.getByRole('button', { name: 'Copy code', exact: true });
  assert.equal(await copy.evaluate(node => node.matches('button.copy-code') &&
    node.type === 'button'), true);
  await copy.click();
  const status = page.locator('.code-header > .copy-status[role=status]');
  assert.equal(await status.textContent(), 'Copied');
  assert.deepEqual(await page.evaluate(() => window.copies), [code]);
  assert.deepEqual(before, []);

  await copy.press('Enter');
  assert.deepEqual(await page.evaluate(() => window.copies), [code, code]);
  assert.equal(await status.textContent(),
    'Could not copy. Select and copy the code instead.');
});

test('thinking updates in place and moves the open, focused disclosure',
  async t => {
    const page = await fixture(t);
    const result = await page.evaluate(hostile => {
      const { renderMessage, renderThinking } = window.transcript;
      const composer = document.querySelector('#composer-thinking');
      const thinking = renderThinking(composer);
      thinking.update('   ');
      const emptyBeforeText = composer.matches(':empty');
      thinking.update('First');
      const disclosure = composer.querySelector('.turn-thinking');
      const summary = disclosure.querySelector('summary');
      const body = disclosure.querySelector('pre');
      summary.focus();
      summary.click();
      const watch = new MutationObserver(() => {});
      watch.observe(disclosure, { subtree: true, attributes: true,
        characterData: true, childList: true });
      thinking.update(hostile);
      const changed = watch.takeRecords().map(record => record.type);
      thinking.update(hostile);
      const repeated = watch.takeRecords().length;
      watch.disconnect();

      const answer = renderMessage({ role: 'assistant', content: 'Answer' });
      document.querySelector('main').append(answer);
      thinking.finish(answer, '');
      const interrupted = renderThinking(composer);
      interrupted.update('Unfinished');
      interrupted.finish(undefined, 'Stopped');
      return {
        emptyBeforeText, changed, repeated,
        text: body.textContent,
        injectedMarkup: body.querySelector('img, script') !== null,
        sameDisclosure: answer.querySelector('.turn-thinking') === disclosure,
        sameSummary: disclosure.querySelector('summary') === summary,
        focused: document.activeElement === summary,
        open: disclosure.open,
        live: disclosure.getAttribute('aria-live'),
        movedLabel: summary.textContent,
        stoppedLabel: composer.querySelector('summary').textContent,
      };
    }, hostile);
    assert.deepEqual(result, {
      emptyBeforeText: true, changed: ['characterData'], repeated: 0,
      text: hostile, injectedMarkup: false, sameDisclosure: true,
      sameSummary: true, focused: true, open: true, live: 'off',
      movedLabel: 'Model thinking', stoppedLabel: 'Latest model thinkingStopped',
    });
  });
