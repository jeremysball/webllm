import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { openSettings, closeSettings, selectRuntime } from './helpers/settings.mjs';

test('model actions give visible feedback before work and Stop responds during initialization', { timeout: 30000 }, async t => {
  const app = await build({
    entryPoints: ['public/app.js'], bundle: true, write: false, format: 'esm',
    define: { __LINUX_WORKER_URL__: '"/fixture"', __ONNX_FILES__: '[]', __INT4_PACK_WORKER_URL__: '"/fixture"' },
    plugins: [{ name: 'fixture-model', setup(builder) {
      builder.onResolve({ filter: /^@wllama\/wllama$/ }, () => ({path:'model',namespace:'fixture'}));
      builder.onLoad({ filter: /.*/, namespace:'fixture' }, () => ({ contents: `
        export class Wllama {
          modelManager = {
            getModels: async () => [],
            downloadModel: async ({url}) => {
              window.sample('cache');
              await new Promise(resolve => window.finishFixtureCache = resolve);
              return { url, files: [{size: 666184064}], size: 666184064,
                validate: () => 'valid' };
            },
          };
          async loadModel(){window.sample('load'); await new Promise(resolve=>window.finishFixtureLoad=resolve);}
          getChatTemplate(){return 'fixture';}
          async createChatCompletion(){window.sample('generation'); throw new Error('unexpected generation');}
        }
      ` }));
    } }],
  });
  const server = spawn(process.execPath, ['server.mjs'], { env:{...process.env,PORT:'0'} });
  t.after(() => server.kill());
  const [address] = await once(server.stdout,'data');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', chromiumSandbox: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers:'block', viewport:{width:390,height:844} });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.samples=[];
    const frames=new Map();
    const visible=()=>{
      const preparing = !document.querySelector('#stop-preparing').hidden;
      const s=document.querySelector(preparing ? '#prepare-status' : '#status');
      return s?.checkVisibility() ? s.textContent : '';
    };
    function frame(){const text=visible(); if(text) frames.set(text,(frames.get(text)??0)+1); requestAnimationFrame(frame);}
    requestAnimationFrame(frame);
    window.sample=phase=>{const text=visible(); window.samples.push({phase,text,frames:frames.get(text)??0}); frames.set(text,0);};
  });
  await page.route('**/assets/app-*.js', route=>route.fulfill({contentType:'text/javascript',body:app.outputFiles[0].text}));
  await page.goto('http://' + String(address).match(/127\.0\.0\.1:\d+/)[0] + '/wllama/');
  await openSettings(page);
  await selectRuntime(page, { model: '0.9B/1B-Q4_K_M', backend: 'cpu' });
  const threadCount = page.locator('#thread-count');
  await threadCount.selectOption('1', { force: true });
  await page.locator('#prepare-model').click();
  await page.waitForFunction(()=>!!window.finishFixtureCache);
  assert.ok(await page.locator('#prepare-status').isVisible());
  await closeSettings(page);
  assert.ok(await page.locator('#stop-preparing').isVisible());
  assert.ok(await page.locator('#prepare-status').isVisible());
  const finishTransfer = () => page.evaluate(() => {
    window.finishFixtureCache();
    delete window.finishFixtureCache;
  });
  await finishTransfer();
  await page.waitForFunction(()=>document.querySelector('#prepare-status').textContent.includes('cached'));
  assert.ok(await page.locator('#prepare-status').isVisible());
  await page.locator('#prompt').fill('Fixture question');
  await page.locator('#prompt').press('Control+Enter');
  await page.waitForFunction(()=>!!window.finishFixtureCache);
  await page.locator('#prepare-feedback-home #prepare-status').filter({hasText:/Downloading via HTTP/}).waitFor();
  await finishTransfer();
  await page.waitForFunction(()=>!!window.finishFixtureLoad);
  const feedback=await page.evaluate(()=>window.samples);
  assert.deepEqual(feedback.map(x=>x.phase),['cache','cache','load']);
  assert.ok(feedback[0].frames >= 1 && feedback[2].frames >= 1,
    JSON.stringify(feedback));
  await page.locator('#stop-chat').click();
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Stopping'));
  await page.evaluate(()=>window.finishFixtureLoad());
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Stopped.');
  assert.equal(await page.evaluate(()=>window.samples.some(x=>x.phase==='generation')),false);
});
