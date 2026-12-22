import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { openSettings, selectRuntime } from './helpers/settings.mjs';
import { packedGitHubRef } from '../public/onnx-source.js';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

test('without an FP16 export neither Send nor Prepare finds a saved model', async t => {
  const url = await serveBrowserEntry(t, {offline:false});
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium', args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => Object.defineProperty(navigator, 'ml', {value:{createContext:async()=>({})}}));
  await page.goto(url);
  await page.locator('#prompt').fill('Keep this draft');
  await page.locator('#chat-form button[type=submit]').click();
  await page.locator('#chat-prepare-model').waitFor();
  assert.match(await page.locator('#status').textContent(), /FP16 is not saved/);
  await page.locator('#chat-prepare-model').click();
  await page.locator('#retry-preparation').waitFor();
  assert.match(await page.locator('#prepare-status').textContent(), /FP16.*unavailable/);
  assert.equal(await page.locator('#prompt').inputValue(), 'Keep this draft');
});

test('explicit Prepare selects only the saved INT4 provider, not the ORT bundle', {timeout:20000}, async t=>{
  const url=await serveBrowserEntry(t,{offline:false});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage({serviceWorkers:'block'});
  await page.addInitScript(()=>Object.defineProperty(navigator,'ml',
    {value:{createContext:async()=>({})}}));
  const pages = 'https://raw.githubusercontent.com/jeremysball/' +
    'webllm-int4-assets/' + packedGitHubRef + '/k2-horizon-09b-int4-v1/';
  const mirror = 'https://mirror.example/k2-int4/';
  const providers = [];
  await page.route('**/*', r => {
    const target = r.request().url();
    if (new URL(target).origin === new URL(url).origin) return r.continue();
    providers.push(target);
    return r.fulfill({status:503,headers:{'Access-Control-Allow-Origin':'*'}});
  });
  const assets=[];
  page.on('request',r=>assets.push(r.url()));
  await page.goto(url);
  await openSettings(page);
  await selectRuntime(page, {model: 'k2-onnx-int4'});
  const settings = page.locator('#int4-source-panel');
  await settings.locator('summary').click();
  await page.waitForFunction(() => document.querySelector('#int4-pack-status')
    .textContent.startsWith('No complete INT4 pack'));
  assert.match(await settings.innerText(), /Selected source: GitHub/);
  assert.deepEqual(providers, []);
  await page.locator('#prepare-model').click();
  await page.waitForFunction(()=>document.querySelector('#prepare-status').textContent.includes('HTTP 503'));
  assert.match(await page.locator('#prepare-status').textContent(), /Checking saved INT4 files and selected source/);
  const retry = page.getByRole('button', {name: /^Retry .*GitHub/});
  assert.ok(await retry.isVisible());
  assert.deepEqual(providers, [pages+'manifest.json']);
  await settings.getByLabel('Prepacked INT4 source').selectOption('https');
  await settings.getByLabel('Public HTTPS directory', {exact:false}).fill(mirror);
  await settings.getByRole('button', {name:'Save INT4 source'}).click();
  await settings.getByText('Selected source: ' + mirror).waitFor();
  assert.ok(await retry.isVisible());
  assert.deepEqual(providers, [pages+'manifest.json']);
  const retryResponse = page.waitForResponse(pages+'manifest.json');
  await retry.click();
  await retryResponse;
  await retry.waitFor();
  assert.deepEqual(providers, [pages+'manifest.json', pages+'manifest.json']);
  await page.locator('#prepare-model').click();
  await page.waitForFunction(() => document.querySelector('#prepare-status')
    .textContent.includes('HTTP 503 from mirror.example'));
  assert.deepEqual(providers, [pages+'manifest.json', pages+'manifest.json', mirror+'manifest.json']);
  assert.ok(!assets.some(url=>new URL(url).pathname.includes('/onnx-int4/')));
  assert.ok(assets.some(url=>/\/onnx-stage-[A-Z0-9]+\.js$/.test(url)));
  assert.ok(!assets.some(url=>/\/onnx-[A-Z0-9]+\.js$/.test(url)));
  assert.ok(!assets.some(url=>/ort-wasm/.test(url)));
});

test('real browser clicks, paints and stops between simulated ORT compile units', {timeout:20000}, async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const observations=[];
  for(const fallback of [false,true]){
    const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
    import {createInt4Model} from './public/onnx-int4.js';
    window.trace={calls:[], frames:0, clicks:[], checkpoints:[]};
    const count=()=>{ trace.frames++;requestAnimationFrame(count);};requestAnimationFrame(count);
    new PerformanceObserver(list=>trace.checkpoints.push(...list.getEntries().map(e=>e.duration))).observe({type:'longtask',buffered:true});
    const ctrl=new AbortController();
    const model=createInt4Model({},async()=>({arrayBuffer:async()=>new ArrayBuffer(8)}),
      status=>document.querySelector('p').textContent=status);
    document.querySelector('#start').onclick=()=>{
      trace.begin=performance.now();
      document.querySelector('p').textContent='Starting';
      model.begin(128,ctrl.signal).catch(e=>{trace.done=performance.now();trace.stopped=e.name;});
    };
    document.querySelector('#tab').onclick=()=>{trace.clicks.push(['tab',performance.now(),trace.frames]);};
    document.querySelector('#stop').onclick=()=>{trace.clicks.push(['stop',performance.now(),trace.frames]);ctrl.abort();};
    `},bundle:true,write:false,format:'esm',define:{__INT4_PACK_WORKER_URL__:'"/none"'},plugins:[{name:'synthetic-native-compile',setup(b){
      if (process.env.DISABLE_CHECKPOINTS) {
        b.onResolve({filter:/ui-checkpoint\.js$/},()=>({path:'no-yield',namespace:'no-yield'}));
        b.onLoad({filter:/.*/,namespace:'no-yield'},()=>({contents:'export const paintCheckpoint=async()=>{};export const inputCheckpoint=()=>async()=>{};'}));
      }
      b.onResolve({filter:/^onnxruntime-web\/all$/},()=>({path:'fake',namespace:'fake'}));
      b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:`export class Tensor {} export const InferenceSession={async create(){
        const start=performance.now();
        while(performance.now()-start<26) {} // one synchronous simulated native unit
        trace.calls.push([start,performance.now(),trace.frames]);
        return {release:async()=>{}};
      }};`}));
    }}]});
    const page=await browser.newPage();
    if(fallback)await page.addInitScript(()=>Object.defineProperty(window,'scheduler',{value:undefined}));
    await page.route('https://fixture.test/**',r=>r.fulfill(r.request().url().endsWith('probe.js')
      ?{contentType:'text/javascript',body:bundle.outputFiles[0].text}
      :{contentType:'text/html',body:'<button id=start>Start</button><button id=tab>UI control</button><button id=stop>Stop</button><p></p><script type=module src="/probe.js"></script>'}));
    await page.goto('https://fixture.test/');
    await page.click('#start');
    await page.waitForFunction(()=>window.trace.calls.length>=1);
    await page.click('#tab');
    await page.click('#stop');
    await page.waitForFunction(()=>Boolean(window.trace.stopped));
    const trace=await page.evaluate(()=>window.trace);
    const tab=trace.clicks[0],stop=trace.clicks[1];
    assert.equal(trace.stopped,'AbortError',JSON.stringify(trace));
    assert.ok(trace.calls.length<12,JSON.stringify(trace));
    assert.ok(tab[2]>0 && stop[2]>=tab[2],JSON.stringify(trace));
    assert.ok(trace.done-stop[1]<160,JSON.stringify(trace));
    observations.push({fallback,...trace});
    await page.close();
  }
  if(process.env.TRACE_PATH)await writeFile(process.env.TRACE_PATH,JSON.stringify(observations,null,2));
});
