import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {openSettings, selectRuntime, runtimeValues} from './helpers/settings.mjs';

test('Settings separates package and model tasks', async t => {
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {...process.env, PORT: '0'},
  });
  t.after(() => server.kill());
  const [line] = await once(server.stdout, 'data');
  const host = String(line).match(/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  for (const [width, paper] of [[390, false], [390, true],
    [1366, false], [1366, true]]) {
  const page = await browser.newPage({viewport: {width, height: 844},
    isMobile: width === 390, hasTouch: width === 390, serviceWorkers: 'block'});
  if (paper) await page.addInitScript(() => localStorage.setItem('k2-paper','1'));
  // Expose the model choice without creating a WebNN device or loading weights.
  await page.addInitScript(() => Object.defineProperty(navigator, 'ml', {
    value: {createContext: async () => ({})},
  }));
  await page.goto(`http://${host}/wllama/`);
  await page.locator('#terminal-tab').click();
  await page.locator('#terminal-mode-linux').click();
  const shortcut = page.locator('#terminal-packages-settings');
  await shortcut.waitFor({state: 'visible'});
  await shortcut.press('Enter');
  const panel = page.locator('#terminal-packages-panel');
  assert.ok(await panel.locator(':scope > summary').evaluate(el =>
    el === document.activeElement));
  const install = await panel.getByText('Download and install').boundingBox();
  assert.ok(install && install.y >= 0 && install.y + install.height <= 844);
  assert.ok(await panel.getByText('Download and install').isVisible());
  assert.equal(await page.locator('#model-settings').isVisible(), false);
  const first = await panel.getByText('Download and install').boundingBox();
  assert.ok(first.y + first.height < 844);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth
    <= innerWidth));
  const help = panel.getByText('About importing', {exact: true});
  await help.press('Space');
  await panel.getByText(/complete Terminal ZIP file/i).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.id ===
    'terminal-packages-settings');

  await openSettings(page);
  const receipt = page.locator('#onnx-model');
  await selectRuntime(page, {model: 'k2-onnx-int4'});
  assert.match(await receipt.innerText(), /753 MB · GitHub \(pinned release\)/);
  const source = page.locator('#int4-source-panel');
  await source.locator('summary').press('Enter');
  await source.getByLabel('Prepacked INT4 source').selectOption('https');
  const mirror = 'https://mirror.example/k2/';
  await source.getByLabel('Public HTTPS directory', {exact: false})
    .fill(mirror);
  await source.getByText('Save INT4 source', {exact: true}).click();
  assert.ok((await receipt.innerText()).includes(mirror));
  await selectRuntime(page, {model: 'k2-onnx'});
  assert.equal((await runtimeValues(page)).model, 'k2-onnx');
  assert.match(await receipt.innerText(), /FP16 · 2.16 GB · Hugging Face/);
  assert.match(await receipt.innerText(), /WebNN .*ONNX CPU/);
  assert.doesNotMatch(await receipt.innerText(), /INT4|mirror\.example/);
  await page.locator('#model-source-options > summary').press('Enter');
  await page.locator('#onnx-source').selectOption('local');
  assert.match(await receipt.innerText(), /Local model folder/);
  await page.locator('#model-source-options > summary').press('Enter');
  assert.ok(await page.locator('#onnx-folder').isVisible());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.shadowRoot
    ?.activeElement?.matches('summary'));
  await page.close();
  }
});
