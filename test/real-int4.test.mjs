import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import {
  openSettings, closeSettings, selectRuntime, runtimeValues,
} from './helpers/settings.mjs';

// Opt in for the full 0.9B conversion and offline generation in a disposable profile.
test('the PWA converts the FP16 export and uses WebNN KV tensors after an offline reload', {
  skip: !process.env.K2_TEST_INT4, timeout: 600_000,
}, async t => {
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '0' }, stdio: ['ignore','pipe','inherit'] });
  t.after(() => server.kill());
  const [message] = await once(server.stdout, 'data');
  const origin = 'http://' + String(message).match(/127\.0\.0\.1:\d+/)[0] + '/wllama/';
  const profile = await mkdtemp(join(tmpdir(), 'k2-int4-pwa-'));
  const browser = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--enable-features=WebMachineLearningNeuralNetwork', '--enable-experimental-web-platform-features'] });
  t.after(async () => { await browser.close(); await rm(profile, { recursive: true, force: true }); });
  const page = await browser.newPage();
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector('#offline-status').textContent.startsWith('Ready for offline use'));
  await openSettings(page);
  await selectRuntime(page, {model: 'k2-onnx-int4'});
  await page.locator('#model-source-options > summary').click();
  await page.locator('#onnx-source').selectOption('local');
  await page.locator('#onnx-folder').setInputFiles(resolve('onnx-export/k2-horizon-0.9b-fp16'));
  await browser.setOffline(true);
  await page.locator('#prepare-model').click();
  await page.waitForFunction(() => !document.querySelector('#prepare-model').disabled, null, { timeout: 240_000 });
  assert.match(await page.locator('#prepare-status').textContent(), /cached on this device/);
  await page.reload();
  await openSettings(page);
  assert.equal((await runtimeValues(page)).model, 'k2-onnx-int4');
  await closeSettings(page);
  await page.locator('#prompt').fill('What is 2 + 2? Answer with just the number.');
  await page.locator('#prompt').press('Control+Enter');
  await page.waitForFunction(() => !document.querySelector('#chat-form button[type=submit]').disabled, null, { timeout: 300_000 });
  const metrics = await page.locator('#generation-metrics').textContent();
  assert.equal(await page.locator('#status').textContent(), 'Generation complete.', metrics);
  assert.match(metrics, /MiB KV in WebNN tensors/);
  assert.match(metrics, /· 0 KV-sized host reads/);
  const last = await page.evaluate(() => JSON.parse(localStorage.getItem('k2-horizon-chat-v1')).messages.at(-1));
  assert.equal(last.role, 'assistant');
  assert.match(last.content, /\b4\b/);
  t.diagnostic(metrics);
});
