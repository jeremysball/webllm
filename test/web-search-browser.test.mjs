import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

const PAGES = 'https://jeremysball.github.io';
const WORKER = 'https://tabrun-search.lordxarus.workers.dev';

const FIXTURE = JSON.stringify({
  results: {
    web: [
      {
        url: 'https://developer.mozilla.org/en-US/docs/WebAssembly',
        title: 'WebAssembly | MDN',
        snippets: ['# WebAssembly', 'Wasm brings near-native speed.'],
      },
      {
        url: 'javascript:alert(1)',
        title: 'Unsafe entry',
        snippets: ['must never render as a link'],
      },
      {
        url: 'https://example.com/guide',
        title: 'Example guide',
        snippets: ['A plain guide.'],
      },
    ],
  },
});

test('chat web search is explicit, renders safe links, survives offline',
  { timeout: 60_000 }, async (t) => {
    const localBase = await serveBrowserEntry(t, { offline: false });
    const localOrigin = new URL(localBase).origin;
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 320, height: 844 },
    });
    const failures = [];
    page.on('pageerror', err => failures.push(err.message));
    let workerCalls = 0;
    let mode = 'results';
    await page.route(WORKER + '/**', async route => {
      workerCalls += 1;
      if (mode === 'offline') return route.abort('internetdisconnected');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': PAGES,
          'cache-control': 'no-store',
        },
        body: JSON.stringify({
          content: FIXTURE,
          link: 'https://you.com/search?q=WebAssembly+MDN',
        }),
      });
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
    const host = page.locator('webllm-web-search');
    await host.waitFor({ state: 'visible' });
    assert.equal(
      await host.evaluate((el) =>
        el.shadowRoot?.querySelector('input') ?? null),
      null);
    assert.equal(workerCalls, 0);
    await page.locator('webllm-web-search button').first().click();
    const input = page.locator('webllm-web-search input[name="q"]');
    await input.waitFor({ state: 'visible' });
    assert.match(
      await page.locator('webllm-web-search .note').innerText(),
      /You\.com/);
    await input.fill('WebAssembly MDN');
    await page.locator('webllm-web-search button[type="submit"]').click();
    const firstLink = page.locator('webllm-web-search li a').first();
    await firstLink.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(
      await firstLink.getAttribute('href'),
      'https://developer.mozilla.org/en-US/docs/WebAssembly');
    assert.equal(workerCalls, 1);
    const hrefs = await host.evaluate((el) => [...(
      el.shadowRoot?.querySelectorAll('a') ?? [])].map((a) => a.href));
    assert.deepEqual(hrefs, [
      'https://you.com/',
      'https://developer.mozilla.org/en-US/docs/WebAssembly',
      'https://example.com/guide',
      'https://you.com/search?q=WebAssembly+MDN',
    ]);
    assert.equal(hrefs.some((href) => href.startsWith('javascript:')), false);
    const shadowText = await host.evaluate((el) =>
      el.shadowRoot?.textContent ?? '');
    assert.match(shadowText, /near-native speed/);
    mode = 'offline';
    await input.fill('second query');
    await page.locator('webllm-web-search button[type="submit"]').click();
    await page.locator('webllm-web-search .error')
      .filter({ hasText: /offline/i })
      .waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(workerCalls, 2);
    await page.locator('#chat-form').waitFor({ state: 'visible' });
    await page.locator('#prompt').fill('still local');
    if (process.env.CAPTURE_DIR) {
      await page.screenshot({
        path: process.env.CAPTURE_DIR + '/web-search-mobile-320.png',
        fullPage: true,
      });
    }
    assert.deepEqual(failures, []);
  });
