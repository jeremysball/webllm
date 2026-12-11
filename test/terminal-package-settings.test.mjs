import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const archive = process.env.WEBLLM_TERMINAL_FIXTURE;
const first = process.env.WEBLLM_TERMINAL_PART_ONE;
const second = process.env.WEBLLM_TERMINAL_PART_TWO;
const bad = process.env.WEBLLM_TERMINAL_BAD_PART_TWO;
test('the Settings panel manages the exact Terminal ZIP locally', {
  timeout: 30000,
  skip: !archive,
}, async t => {
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {...process.env, PORT: '0'},
  });
  t.after(() => { server.kill(); });
  const [address] = await once(server.stdout, 'data');
  const origin = 'http://' + String(address).match(/127\.0\.0\.1:\d+/)[0];
  const directory = await mkdtemp(join(process.env.BROWSER_TMP ?? tmpdir(),
    'webllm-settings-'));
  const browser = await chromium.launchPersistentContext(directory, {
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-background-networking'],
    viewport: {width: 390, height: 844},
  });
  t.after(async () => {
    await browser.close();
    await rm(directory, {recursive: true, force: true});
  });
  const page = await browser.newPage();
  const runtimeRequests = [];
  page.on('request', request => {
    if (request.url().includes('/omp-runtime/') ||
      !request.url().startsWith(origin)) runtimeRequests.push(request.url());
  });
  await page.goto(origin + '/wllama/');
  await page.locator('webllm-settings-menu summary').click();
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await page.getByText('Terminal packages', {exact: true})
    .filter({visible: true}).click();
  const panel = page.locator('webllm-terminal-packages');
  await panel.getByText('No Terminal runtime installed.').waitFor();
  assert.equal(await panel.getByRole('link', {name: /Google Drive/}).count(), 0);
  const input = panel.locator('input[type=file]');
  assert.ok(await input.getAttribute('accept').then(value =>
    value.includes('.bin')));
  if (first && second && bad) {
    await input.setInputFiles(first);
    await panel.getByRole('status').getByText(/both matching package parts/)
      .waitFor();
    await input.setInputFiles([first, bad]);
    await panel.getByRole('status').getByText(/Import failed:/).waitFor();
    assert.doesNotMatch(await panel.getByRole('status').innerText(),
      /both matching package parts/);
    await panel.getByText('No Terminal runtime installed.').waitFor();
    await input.setInputFiles([second, first]);
    await panel.getByText('Installed runtime: omp-read-1', {exact: true})
      .waitFor();
    await panel.getByRole('button', {name: 'Remove omp-read-1'}).click();
    await panel.getByText('No Terminal runtime installed.').waitFor();
  }
  await panel.locator('input[type=file]').setInputFiles(archive);
  await panel.getByText('Installed runtime: omp-read-1', {exact: true})
    .waitFor();
  await panel.getByRole('status').getByText('Installed runtime omp-read-1.')
    .waitFor();
  if (process.env.CAPTURE_DIR) await page.screenshot({
    path: join(process.env.CAPTURE_DIR, 'terminal-packages-390.png'),
  });
  await page.keyboard.press('Escape');
  await page.locator('webllm-settings-menu summary').click();
  await page.getByRole('button', {name: 'Settings', exact: true}).click();
  await panel.getByText('Installed runtime: omp-read-1', {exact: true})
    .waitFor();
  await panel.getByRole('button', {name: 'Remove omp-read-1'}).click();
  await panel.getByText('No Terminal runtime installed.').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: 'Terminal', exact: true}).click();
  const shortcut = page.locator('#terminal-packages-settings');
  await shortcut.focus();
  await page.keyboard.press('Enter');
  assert.ok(await page.locator('#terminal-packages-panel summary')
    .evaluate(node => node === document.activeElement));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.id ===
    'terminal-packages-settings');
  assert.deepEqual(runtimeRequests, []);
});
