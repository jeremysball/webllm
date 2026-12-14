import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { models } from '../public/model-catalog.js';
import {
  serveBrowserEntry, streamingModel,
} from './helpers/browser-entry.mjs';
import {
  closeSettings, openSettings, runtimeModelIds, runtimeValues,
} from './helpers/settings.mjs';

const smallK2 = '0.9B/1B-Q4_K_M';
const formerCall = { id: 'legacy', type: 'function',
  function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' } };
const history = [
  { role: 'user', content: 'Earlier prompt' },
  { role: 'assistant', content: 'Earlier answer', tool_calls: [formerCall] },
  { role: 'assistant', content: null, tool_calls: [formerCall] },
  { role: 'tool', content: 'Earlier tool data', tool_call_id: 'legacy' },
  { role: 'assistant', content: 'Later text after the tool turn' },
];
const edit = { role: 'edit', path: 'fixture.txt', before: 'old text', after: 'new text' };
const expectedContext = [
  { role: 'user', content: 'Earlier prompt' },
  { role: 'assistant', content: 'Earlier answer' },
  { role: 'assistant', content: 'Later text after the tool turn' },
];
const historyKey = 'k2-horizon-chat-v1';

test('desktop and mobile open old sessions as plain Chat and stream without tools',
  { timeout: 12_000 }, async t => {
    const url = await serveBrowserEntry(t, {
      capabilities: { version: 'omp-read-1', terminal: true },
      plugins: [streamingModel, {name: 'workspace-fixture',
        setup(builder) {
          builder.initialOptions.define.__BROWSER_OMP_WORKER_VERSION__ =
            '"fixture"';
        }}],
    });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    for (const mobile of [false, true]) {
      const model = mobile ? smallK2 : 'qwen-coder-1.5b';
      const draft = mobile ? '  Draft from OMP\n' : '  Draft from Coding Agent\n';
      const stored = mobile ? history : { messages: history, entries: [...history, edit] };
      const context = await browser.newContext({
        isMobile: mobile, hasTouch: mobile,
        viewport: mobile ? { width: 320, height: 844 } : { width: 1100, height: 800 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(3_000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(({ model, draft, stored, mobile, formerCall }) => {
        const key = 'k2-horizon-chat-v1';
        if (!localStorage.getItem(key)) {
          localStorage.setItem(key, JSON.stringify(stored));
          localStorage.setItem('k2-horizon-model-v1', JSON.stringify({
            backend: 'cpu', model, mode: mobile ? 'omp' : 'agent',
          }));
          sessionStorage.setItem('webllm-update-draft', draft);
        }
        Object.defineProperty(window, 'showDirectoryPicker', {
          value: mobile ? undefined : async options => {
            window.folderMode = options.mode;
            return { name: 'fixture-project' };
          },
        });
        window.streamChat = async ({ messages, tools, onData }) => {
          window.lastChat = { messages, hasTools: tools !== undefined };
          onData({ choices: [{ delta: { content: 'Streamed ',
            tool_calls: [{ index: 0, ...formerCall }] } }] });
          await new Promise(resolve => { window.finishChat = resolve; });
          onData({ choices: [{ delta: { content: 'plain answer' }, finish_reason: 'stop' }] });
        };
      }, { model, draft, stored, mobile, formerCall });
      await page.goto(url);
      const chat = page.getByRole('heading', { name: 'Chat', exact: true });
      const prompt = page.getByRole('textbox', { name: 'Message' });
      assert.ok(await chat.isVisible());
      assert.equal(await prompt.inputValue(), draft);
      assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), historyKey), stored);
      assert.ok(await page.getByText('Earlier answer', { exact: true }).isVisible());
      assert.ok(await page.getByText('Later text after the tool turn', { exact: true }).isVisible());
      const archive = page.getByText('Earlier tool result', { exact: true });
      await archive.click();
      assert.ok(await page.getByText(/Earlier tool data/).isVisible());
      if (!mobile) {
        await page.getByText('Earlier edit proposal', { exact: true }).click();
        assert.ok(await page.getByText(/new text/).isVisible());
        assert.equal(await page.locator('.message-archive button, .message-archive a').count(), 0);
      }
      assert.equal(await page.getByRole('button', { name: 'Open project folder' }).count(), 0);
      await openSettings(page);
      assert.equal(await page.getByRole('combobox', { name: 'Mode', exact: true }).count(), 0);
      const ids = await runtimeModelIds(page);
      const grouped = [...new Set(models.map(entry =>
        ['k2-onnx', 'k2-onnx-int4', '0.9B/1B-Q4_K_M', '0.9B/1B-Q8_0']
          .includes(entry.id) ? 'k2-horizon-0.9b' : entry.id))];
      assert.deepEqual(ids, grouped);
      assert.equal((await runtimeValues(page)).model, model);
      assert.ok(await page.getByRole('button', { name: 'Prepare model' }).isVisible());
      await closeSettings(page);
      await page.getByRole('button', { name: 'Terminal', exact: true }).click();
      assert.equal(await prompt.isVisible(), false);
      const folder = page.getByRole('button', { name: 'Open project folder' });
      if (mobile) {
        await page.getByText(/Browser OMP needs a secure/).waitFor();
        assert.equal(await folder.count(), 0);
      } else {
        await page.getByText(
          /Run OMP with K2 in a temporary copy of a project folder/)
          .waitFor();
        await page.getByRole('button', { name: 'Prepare K2 Q4' }).waitFor();
        await folder.click();
        await page.getByText('fixture-project', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.folderMode), 'read');
      }
      const brand = page.getByRole('link', { name: 'Tabrun', exact: true });
      await brand.press('Enter');
      assert.equal(await prompt.inputValue(), draft);
      await page.locator('#terminal-tab').click();
      if (!mobile) await page.getByText('fixture-project', { exact: true }).waitFor();
      await brand.press('Enter');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('Streamed', { exact: true }).waitFor();
      assert.equal(await page.locator('#status').textContent(), 'Writing answer');
      assert.deepEqual(await page.evaluate(() => window.lastChat), {
        hasTools: false, messages: [...expectedContext, { role: 'user', content: draft.trim() }],
      });
      await page.evaluate(() => window.finishChat());
      await page.getByText('Generation complete.', { exact: true }).waitFor();
      assert.ok(await page.getByText('Streamed plain answer', { exact: true }).isVisible());
      assert.doesNotMatch(await page.locator('#generation-activity').textContent(), /Tool call|Tool result|read_file/);
      const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), historyKey);
      assert.deepEqual(saved.messages.slice(0, history.length), history);
      if (!mobile) assert.deepEqual(saved.entries[history.length], edit);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.waitForFunction(() => navigator.serviceWorker.controller &&
        document.querySelector('#offline-status').dataset.state === 'ready');
      await context.setOffline(true);
      await page.reload();
      await page.getByText('Streamed plain answer', { exact: true }).waitFor();
      assert.ok(await chat.isVisible());
      assert.equal(await prompt.inputValue(), '');
      assert.equal(await page.locator('#prepare-feedback-home #prepare-feedback').isVisible(), false);
      assert.equal(await page.evaluate(async () =>
        (await fetch('./runtime/fixture.bin')).text()), 'offline fixture runtime');
      assert.deepEqual(errors, []);
      await context.close();
    }
  });
