import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

const artifact = resolve(process.env.VISION_ARTIFACT || '.vision-site');
test('packaged vision toys: desktop/mobile, offline animation and camera lifecycle', { timeout: 60000 }, async t => {
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const relative = pathname.replace(/^\/wllama\//, '/');
    const file = resolve(artifact, '.' + (relative.endsWith('/') ? relative + 'index.html' : relative));
    if (!file.startsWith(artifact + '/')) { res.writeHead(404).end(); return; }
    try {
      const bytes = await readFile(file);
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' })[extname(file)] || 'application/octet-stream');
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await t.test(`${viewport.width}px`, async () => {
      const context = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
      const page = await context.newPage();
      const errors = [], external = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (!request.url().startsWith(origin)) external.push(request.url()); });
      await page.addInitScript(() => {
        window.visionProbe = { requests: 0, stopped: 0, frames: 0, resolve: null, reject: null, hidden: false };
        const original = CanvasRenderingContext2D.prototype.putImageData;
        CanvasRenderingContext2D.prototype.putImageData = function (...args) {
          if (this.canvas.closest('#vision-toys')) window.visionProbe.frames++;
          return original.apply(this, args);
        };
        Object.defineProperty(document, 'hidden', { get: () => window.visionProbe.hidden });
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: constraints => {
          if (constraints.audio !== false) throw Error('Audio requested');
          window.visionProbe.requests++;
          return new Promise((accept, reject) => {
            window.visionProbe.reject = () => reject(new DOMException('Denied', 'NotAllowedError'));
            window.visionProbe.resolve = () => {
              const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
              const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(40, 40, 80, 80);
              const stream = canvas.captureStream(30);
              for (const track of stream.getTracks()) {
                const stop = track.stop.bind(track);
                track.stop = () => { window.visionProbe.stopped++; stop(); };
              }
              accept(stream);
            };
          });
        } });
      });
      await page.goto(origin + (process.env.VISION_BASE || '/wllama/'));
      await page.locator('webllm-settings-menu summary').click();
      await page.locator('#models-control').click();
      await page.locator('#settings-toys-tab').click();
      await page.waitForFunction(() => window.visionProbe.frames > 4);
      assert.equal(await page.evaluate(() => window.visionProbe.requests), 0);
      const pixels = () => page.locator('#vision-toys canvas').evaluate(c => Array.from(c.getContext('2d').getImageData(0,0,320,180).data).filter((_,i) => i % 4 !== 3).some(v => v > 0));
      assert.equal(await pixels(), true);
      await page.locator('#vision-effect').selectOption('edges');
      await page.waitForFunction(() => document.querySelector('#vision-threshold').max === '1020');
      await page.locator('#vision-threshold').fill('120');
      assert.equal(await page.locator('#vision-threshold-value').textContent(), '120');
      assert.equal(await pixels(), true);
      const overflow = await page.locator('#vision-toys').evaluate(el => el.scrollWidth > el.clientWidth);
      assert.equal(overflow, false);
      if (process.env.VISION_EVIDENCE_DIR) {
        await mkdir(process.env.VISION_EVIDENCE_DIR, { recursive: true });
        await page.locator('#vision-toys').screenshot({ path: join(process.env.VISION_EVIDENCE_DIR, `toys-${viewport.width}.png`) });
      }
      // Resolve permission after leaving Toys: the late track must be stopped.
      await page.locator('#vision-camera').click();
      await page.locator('#settings-general-tab').click();
      await page.evaluate(() => window.visionProbe.resolve());
      await page.waitForFunction(() => window.visionProbe.stopped === 1);
      await page.locator('#settings-toys-tab').click();
      await page.locator('#vision-camera').click();
      await page.evaluate(() => window.visionProbe.reject());
      await page.getByRole('status').filter({ hasText: 'Camera unavailable or permission denied' }).waitFor();
      const before = await page.evaluate(() => window.visionProbe.frames);
      await page.waitForFunction(n => window.visionProbe.frames > n + 2, before);
      // Exercise live fake-source playback, effect switch, document hide and close.
      for (const leave of ['switch', 'hide', 'restore', 'close']) {
        await page.locator('#vision-camera').click();
        await page.evaluate(() => window.visionProbe.resolve());
        await page.getByRole('status').filter({ hasText: 'Camera on' }).waitFor();
        const stops = await page.evaluate(() => window.visionProbe.stopped);
        if (leave === 'switch') await page.locator('#vision-effect').selectOption('motion');
        if (leave === 'hide') await page.evaluate(() => { window.visionProbe.hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
        if (leave === 'restore') {
          const beforeRestore = await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
            window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
            return window.visionProbe.frames;
          });
          await page.waitForFunction(n => window.visionProbe.frames > n + 1, beforeRestore);
          assert.ok(await page.locator('#vision-camera').isEnabled());
        }
        if (leave === 'close') await page.keyboard.press('Escape');
        await page.waitForFunction(n => window.visionProbe.stopped === n + 1, stops);
        if (leave === 'hide' || leave === 'close') {
          const frames = await page.evaluate(() => window.visionProbe.frames);
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          assert.equal(await page.evaluate(() => window.visionProbe.frames), frames);
        }
        if (leave === 'hide') await page.evaluate(() => { window.visionProbe.hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      }
      // The real packaged service worker must restore the entire UI offline.
      await page.waitForFunction(() => document.querySelector('#offline-status').textContent.startsWith('App saved for offline use'));
      await context.setOffline(true);
      await page.reload();
      await page.locator('webllm-settings-menu summary').click();
      await page.locator('#models-control').click();
      await page.locator('#settings-toys-tab').click();
      await page.waitForFunction(() => window.visionProbe.frames > 3);
      assert.equal(await pixels(), true);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      await context.close();
    });
  }
});
