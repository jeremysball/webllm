import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';
import { closeSettings, openSettings, selectRuntime } from './helpers/settings.mjs';

const k2 = '0.9B/1B-Q4_K_M';

test('Chat and Browser OMP default to HTTP and honor explicit Xet with fallback',
  { timeout: 30_000 }, async t => {
    const origin = await serveBrowserEntry(t, { plugins: [{
      name: 'transport-fixture',
      setup(builder) {
        builder.initialOptions.define.__BROWSER_OMP_WORKER_VERSION__ = '"fixture"';
        builder.onResolve({ filter: /^(?:@wllama\/wllama|.*(?:omp-session\/offline|terminal-model-runtime)\.ts)$/ },
          ({ path }) => ({ path, namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
          export const prepareBrowserOmpRuntime = async () => {};
          export const prepareTerminalWasm = async () => new Blob();
          export class Wllama {
            modelManager = {
              getModels: async () => [],
              cacheManager: {getNameFromURL: async () => 'fixture.gguf', getSize: async () => -1},
              downloadModel: async ({ url }, { signal, progressCallback }) => {
                if (!url.endsWith('K2-Horizon-1B-Q4_K_M.gguf')) throw Error('wrong model');
                progressCallback({loaded: 166546016, total: 666184064});
                await new Promise((_, reject) => signal.addEventListener('abort',
                  () => reject(signal.reason), { once: true }));
              },
            };
            async exit() {}
          }`,
        }));
      },
    }] });
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    for (const flow of ['chat', 'omp']) {
      for (const transport of ['http', 'xet']) {
        const page = await browser.newPage({ serviceWorkers: 'block' });
        page.setDefaultTimeout(4000);
        let xetRequests = 0;
        page.on('request', req => {
          if (new URL(req.url()).pathname.endsWith('/xet/xet-stream.js')) xetRequests++;
        });
        await page.goto(origin);
        await openSettings(page);
        const details = page.locator('#model-settings');
        if (!await details.evaluate(el => el.open)) await details.locator('summary').click();
        const mode = page.locator('#gguf-transport');
        assert.equal(await mode.inputValue(), 'http');
        if (transport === 'xet') await mode.selectOption('xet');
        if (flow === 'chat') await selectRuntime(page, { backend: 'cpu', model: k2 });
        await closeSettings(page);
        const label = transport === 'xet' ? 'Downloading via HTTP fallback' : 'Downloading via HTTP';
        if (flow === 'chat') {
          await page.locator('#prompt').fill('Fixture question');
          await page.locator('#prompt').press('Control+Enter');
          await page.locator('#status').filter({ hasText: label }).waitFor();
          await page.locator('#stop-chat').click();
        } else {
          await page.locator('#terminal-tab').click();
          await page.locator('#terminal-mode-omp').check();
          const inference = page.locator('#terminal-inference');
          if (!await inference.evaluate(el => el.open)) await inference.locator('summary').click();
          await page.locator('#terminal-prepare').click();
          await page.getByText(`${label} · K2 Q4`, { exact: true }).waitFor();
          await page.locator('#terminal-cancel').click();
        }
        assert.equal(xetRequests, transport === 'xet' ? 1 : 0, `${flow}: ${transport}`);
        await page.close();
      }
    }
  });
