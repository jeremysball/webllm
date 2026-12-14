import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

const PAGES = 'https://jeremysball.github.io';
const PROVIDER = 'https://html.duckduckgo.com';

const FIXTURE = `
<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdeveloper.mozilla.org%2Fen-US%2Fdocs%2FWebAssembly&amp;rut=x">WebAssembly | MDN</a>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Wasm brings near-native speed.</a>
<a class="result__a" href="javascript:alert(1)">Unsafe entry</a>
<a class="result__snippet" href="javascript:alert(1)">must never render as a link</a>
<a class="result__a" href="https://example.com/guide">Example guide</a>
<a class="result__snippet" href="https://example.com/guide">A plain guide.</a>`;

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
    let providerCalls = 0;
    let mode = 'results';
    await page.route(PROVIDER + '/**', async route => {
      providerCalls += 1;
      if (mode === 'offline') return route.abort('internetdisconnected');
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: {
          'access-control-allow-origin': PAGES,
          'cache-control': 'no-store',
        },
        body: FIXTURE,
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
    assert.equal(providerCalls, 0);
    await page.locator('webllm-web-search button').first().click();
    const input = page.locator('webllm-web-search input[name="q"]');
    await input.waitFor({ state: 'visible' });
    const info = page.locator('webllm-web-search .note summary');
    const provider = page.locator('webllm-web-search .note a');
    assert.equal(await provider.isVisible(), false);
    await info.click();
    assert.equal(await provider.isVisible(), true);
    assert.equal(providerCalls, 0);
    assert.match(
      await page.locator('webllm-web-search .note').innerText(),
      /DuckDuckGo/);
    await input.fill('WebAssembly MDN');
    await page.locator('webllm-web-search button[type="submit"]').click();
    const firstLink = page.locator('webllm-web-search li a').first();
    await firstLink.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(
      await firstLink.getAttribute('href'),
      'https://developer.mozilla.org/en-US/docs/WebAssembly');
    assert.equal(providerCalls, 1);
    const hrefs = await host.evaluate((el) => [...(
      el.shadowRoot?.querySelectorAll('a') ?? [])].map((a) => a.href));
    assert.deepEqual(hrefs, [
      'https://duckduckgo.com/',
      'https://developer.mozilla.org/en-US/docs/WebAssembly',
      'https://example.com/guide',
      'https://duckduckgo.com/?q=WebAssembly%20MDN',
    ]);
    assert.equal(hrefs.some((href) => href.startsWith('javascript:')), false);
    const shadowText = await host.evaluate((el) =>
      el.shadowRoot?.textContent ?? '');
    assert.match(shadowText, /near-native speed/);
    mode = 'offline';
    await input.fill('second query');
    await page.locator('webllm-web-search button[type="submit"]').click();
    // Blocked in-page fetch: explicit external link, labelled as
    // external — never presented as embedded results.
    await page.locator('webllm-web-search .error')
      .filter({ hasText: /could not load embedded/i })
      .waitFor({ state: 'visible', timeout: 10_000 });
    const external = page.locator('webllm-web-search a')
      .filter({ hasText: /external site/i }).first();
    await external.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await external.getAttribute('href'),
      'https://duckduckgo.com/?q=second%20query');
    assert.equal(providerCalls, 2);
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
