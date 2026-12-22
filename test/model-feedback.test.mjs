import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openSettings, closeSettings, selectRuntime } from './helpers/settings.mjs';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';
import { models } from '../public/model-catalog.js';

const bytes = models.find(entry => entry.id === '0.9B/1B-Q4_K_M').bytes;

test('model actions give visible feedback before work and Stop responds during initialization', { timeout: 30000 }, async t => {
  const url = await serveBrowserEntry(t, {
    offline: false,
    plugins: [{ name: 'fixture-model', setup(builder) {
      builder.onResolve({ filter: /^@wllama\/wllama$/ }, () => ({path:'model',namespace:'fixture'}));
      builder.onLoad({ filter: /.*/, namespace:'fixture' }, () => ({ contents: `
        const saved = [];
        export class ModelManager {
          async getModels() { return saved; }
          async downloadModel({url}) {
            window.sample('cache');
            await new Promise(resolve => window.finishFixtureCache = resolve);
            const model = {url, files: [], loraUrls: [], size: ${bytes},
              validate: () => 'valid'};
            saved.push(model);
            return model;
          }
        }
        export class Wllama {
          modelManager = new ModelManager();
          async loadModel(){window.sample('load'); await new Promise(resolve=>window.finishFixtureLoad=resolve);}
          async exit(){window.exited=true;}
          getChatTemplate(){return 'fixture';}
          async createChatCompletion(){window.sample('generation'); throw new Error('unexpected generation');}
        }
      ` }));
    } }],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers:'block', viewport:{width:390,height:844} });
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
  await page.goto(url);
  await openSettings(page);
  await selectRuntime(page, {model:'0.9B/1B-Q4_K_M', backend:'cpu'});
  await page.locator('#prepare-model').click();
  await page.waitForFunction(()=>!!window.finishFixtureCache);
  assert.ok(await page.locator('#prepare-status').isVisible());
  await closeSettings(page);
  assert.ok(await page.locator('#stop-preparing').isVisible());
  assert.ok(await page.locator('#prepare-status').isVisible());
  await page.evaluate(()=>window.finishFixtureCache());
  await page.waitForFunction(()=>document.querySelector('#prepare-status').dataset.receipt === 'done');
  assert.ok(await page.locator('#prepare-status').isVisible());
  await page.locator('#prompt').fill('Fixture question');
  await page.locator('#prompt').press('Control+Enter');
  await page.waitForFunction(()=>!!window.finishFixtureLoad);
  const feedback=await page.evaluate(()=>window.samples);
  assert.deepEqual(feedback.map(x=>x.phase),['cache','load']);
  assert.ok(feedback.every(x=>x.text && x.frames>=1), JSON.stringify(feedback));
  await page.locator('#stop-chat').click();
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Stopping'));
  await page.evaluate(()=>window.finishFixtureLoad());
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Stopped.');
  assert.equal(await page.evaluate(()=>window.exited),true);
  assert.equal(await page.locator('#prompt').inputValue(),'Fixture question');
  assert.equal(await page.evaluate(()=>window.samples.some(x=>x.phase==='generation')),false);
});
