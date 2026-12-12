import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const contentType = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'],
  ['.webmanifest', 'application/manifest+json'],
]);
const site = resolve(process.env.PAGES_ARTIFACT ?? '_site');

function serveArtifact() {
  return createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const prefix = '/webllm/';
    const relative = path.slice(prefix.length);
    const filename = resolve(site, relative.endsWith('/') || !relative
      ? relative + 'index.html' : relative);
    if (!path.startsWith(prefix) || !filename.startsWith(site + '/')) {
      response.writeHead(404).end();
      return;
    }
    try {
      const contents = await readFile(filename);
      const mime = contentType.get(extname(filename));
      if (mime) response.setHeader('Content-Type', mime);
      response.end(contents);
    } catch {
      response.writeHead(404).end();
    }
  });
}

test('packaged Pages opens Settings and Terminal installer', async t => {
  const server = serveArtifact();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());

  for (const route of ['/webllm/', '/webllm/latest/']) {
    await t.test(route, async () => {
      const page = await browser.newPage();
      try {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + route);
        await page.waitForFunction(() => globalThis.crossOriginIsolated,
          null, { timeout: 15000 });
        if (route === '/webllm/') {
          await page.context().setOffline(true);
          await page.reload();
        }
        await page.locator('webllm-settings-menu')
          .waitFor({ state: 'visible', timeout: 3000 });
        assert.deepEqual(errors, [], route + ' must initialize cleanly');
        await page.locator('webllm-settings-menu summary').click();
        await page.locator('#models-control').click();
        const dialog = page.getByRole('dialog', { name: 'Settings' });
        await dialog.waitFor({ state: 'visible', timeout: 3000 });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 3000 });

        await page.locator('#terminal-tab').click();
        await page.locator('#terminal-packages-settings').click();
        const installer = page.getByRole('dialog', {
          name: 'Terminal installer', exact: true,
        });
        await installer.waitFor({ state: 'visible', timeout: 3000 });
        await installer.locator('#terminal-packages-panel')
          .waitFor({ state: 'visible', timeout: 3000 });
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }
});
