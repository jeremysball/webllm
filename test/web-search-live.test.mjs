import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

const PAGES = 'https://jeremysball.github.io';
const WORKER = 'https://tabrun-search.lordxarus.workers.dev';
const live = process.env.WEB_SEARCH_LIVE === '1';

async function searchOnce(browser, localOrigin, viewport, shotName) {
  const page = await browser.newPage({
    serviceWorkers: 'block',
    viewport,
  });
  await page.route(PAGES + '/**', async route => {
    const url = new URL(route.request().url());
    let path = url.pathname;
    if (path === '/webllm' || path === '/webllm/') path = '/wllama/';
    const response = await fetch(localOrigin + path + url.search);
    return route.fulfill({
      status: response.status,
      contentType: response.headers.get('content-type')
        ?? 'application/octet-stream',
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(PAGES + '/webllm/');
  await page.locator('webllm-web-search button').first().click();
  const input = page.locator('webllm-web-search input[name="q"]');
  await input.waitFor({ state: 'visible', timeout: 15_000 });
  await input.fill('WebAssembly MDN');
  await page.locator('webllm-web-search button[type="submit"]').click();
  const firstLink = page.locator('webllm-web-search li a').first();
  await firstLink.waitFor({ state: 'visible', timeout: 30_000 });
  const href = await firstLink.getAttribute('href') ?? '';
  assert.match(href, /^https?:\/\//);
  assert.match(await firstLink.innerText(), /\S/);
  const acao = await page.evaluate(async (worker) => {
    const response = await fetch(
      worker + '/api/search?provider=you&query=MDN');
    return response.headers.get('access-control-allow-origin');
  }, WORKER);
  assert.equal(acao, PAGES);
  if (process.env.CAPTURE_DIR) {
    await page.screenshot({
      path: process.env.CAPTURE_DIR + '/' + shotName,
      fullPage: true,
    });
  }
  await page.close();
}

test('live worker search renders real results at Pages origin',
  { skip: !live, timeout: 180_000 }, async (t) => {
    const localBase = await serveBrowserEntry(t, { offline: false });
    const localOrigin = new URL(localBase).origin;
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    await searchOnce(
      browser, localOrigin, { width: 1280, height: 800 },
      'web-search-desktop.png');
    await searchOnce(
      browser, localOrigin, { width: 390, height: 844 },
      'web-search-mobile.png');
  });
