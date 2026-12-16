import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {serveBrowserEntry} from './helpers/browser-entry.mjs';
import {
  openSettings, closeSettings, selectRuntime, runtimeValues,
} from './helpers/settings.mjs';

test('a prepared WebNN model cannot gate or power the local shell',
  {timeout:20000}, async t => {
    const origin = await serveBrowserEntry(t, {
      capabilities:{version:'omp-read-1',terminal:true},offline:false,
      plugins:[{name:'terminal-independence',setup(b) {
        b.onResolve({filter:/terminal-(boot-assets\.js|model-runtime\.ts)$/},
          args=>({namespace:'isolated',path:args.path.includes('boot')
            ? 'package' : 'runtime'}));
        b.onResolve({filter:/guest-terminal-transport\.js$/},
          ()=>({namespace:'isolated',path:'guest'}));
        b.onResolve({filter:/^@wllama\/wllama$/},
          ()=>({namespace:'isolated',path:'model'}));
        b.onLoad({namespace:'isolated',filter:/.*/}, args=>({contents:{
          package:`
            export const terminalInstalled = async () => window.packageReady;
            export async function loadTerminalBootAssets() {
              if (!window.packageReady) throw Error('Missing local runtime');
              return {};
            }`,
          runtime:`
            export const prepareTerminalWasm = async () => new Blob(['fake']);`,
          model:`
            export class Wllama {
              modelManager = {
                getModels: async () => [],
                getModelOrDownload: async ({url}, opts) => {
                  window.modelFetches.push(url);
                  if (window.modelFetches.length === 1) {
                    opts.progressCallback({loaded:25, total:100});
                    await new Promise(resolve=>window.finishTransfer=resolve);
                  }
                  return {url,size:666184064,validate:()=>'valid'};
                },
              };
              setCompat() {}
              async loadModel() {
                window.loads++;
                await new Promise((resolve,reject) => {
                  window.resolveModel = resolve;
                  window.rejectModel = reject;
                });
              }
              getChatTemplate() { return 'fixture'; }
              async exit() { window.modelExits++; }
            }`,
          guest:`
            export async function openGuestTerminal({getModel,onData}) {
              window.boots++;
              window.resolveCurrentModel = getModel;
              return {
                write(s) { window.shellInput += s; onData(s); },
                resize() {},
                async close() { window.shellCloses++; }
              };
            }`,
        }[args.path]}));
      }}],
    });
    const browser = await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args:['--no-sandbox'],
    });
    t.after(()=>browser.close());
    const page = await browser.newPage({serviceWorkers:'block',
      viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    page.setDefaultTimeout(5500);
    await page.addInitScript(()=>{
      window.packageReady = false;
      window.boots = window.loads = window.shellCloses = window.modelExits = 0;
      window.modelFetches = [];
      window.shellInput = '';
      window.showDirectoryPicker = async () => undefined;
      Object.defineProperty(navigator,'ml',
        {value:{createContext:async()=>({})}});
    });
    await page.goto(origin);
    const paths = ['model.onnx','tokenizer.json','tokenizer_config.json',
      'model.model.embed_tokens.weight'];
    const prepared = await page.evaluate(async paths => {
      const cache = await caches.open('k2-onnx-export-v1');
      for (const path of paths) await cache.put('./.onnx-cache/public/3/'+path,
        new Response(new Uint8Array([2,3,5])));
      return (await cache.keys()).length;
    }, paths);
    assert.equal(prepared,paths.length);
    await page.locator('#prompt').fill('Keep the Chat draft.');
    await openSettings(page);
    await selectRuntime(page, {model: 'k2-onnx', backend: 'webnn'});
    await closeSettings(page);
    await page.locator('#terminal-tab').click();
    await page.locator('#terminal-mode-linux').click();
    const install = page.getByRole('button',{name:'Install Linux package'});
    await install.waitFor();
    assert.ok(await page.locator('#terminal-start').isHidden());
    if (process.env.CAPTURE_DIR) await page.screenshot({path:
      process.env.CAPTURE_DIR+'/missing-terminal-runtime-390-dark.png'});
    await install.press('Enter');
    await page.getByRole('dialog').waitFor();
    assert.ok(await page.locator('#terminal-packages-panel > summary')
      .evaluate(e=>e===document.activeElement));
    await page.keyboard.press('Escape');
    await page.locator('#settings-dialog').waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement?.id ===
      'terminal-packages-settings');

    await page.evaluate(()=>{
      window.packageReady = true;
      document.dispatchEvent(new Event('terminal-package-change'));
    });
    const start = page.getByRole('button',{name:'Start Linux'});
    await start.waitFor();
    const startupNetwork = [];
    const record = request => startupNetwork.push(request.url());
    page.on('request',record);
    await start.press('Enter');
    await page.waitForFunction(()=>window.boots===1 && window.resolveCurrentModel);
    await page.getByRole('textbox',{name:'Terminal input'}).waitFor({state:'attached'});
    await page.keyboard.type('before');
    await page.waitForFunction(()=>window.shellInput.includes('before'));
    page.off('request',record);
    assert.deepEqual(startupNetwork, []);
    assert.deepEqual(await page.evaluate(()=>[
      window.loads,window.modelFetches.length,
      Boolean(window.resolveCurrentModel()),
    ]),[0,0,false]);
    assert.equal((await runtimeValues(page)).model,'k2-onnx');
    assert.equal((await runtimeValues(page)).backend,'webnn');

    await page.locator('#terminal-inference > summary').click();
    await page.locator('#terminal-prepare').click();
    const meter = page.locator('#terminal-model-transfer');
    await meter.waitFor();
    assert.deepEqual(await meter.evaluate(m=>[m.value,m.max]), [25,100]);
    await page.evaluate(()=>window.finishTransfer());
    await page.waitForFunction(()=>window.loads===1);
    assert.ok(await meter.isHidden());
    await page.getByRole('textbox',{name:'Terminal input'}).focus();
    await page.keyboard.type('-during');
    await page.waitForFunction(()=>window.shellInput.includes('-during'));
    assert.ok(await page.locator('#terminal-cancel').isVisible());
    await page.locator('#terminal-cancel').click();
    await page.evaluate(()=>window.resolveModel());
    await page.waitForFunction(()=>window.modelExits===1);
    await page.getByRole('textbox',{name:'Terminal input'}).focus();
    await page.keyboard.type('-after-cancel');
    await page.waitForFunction(()=>window.shellInput.includes('-after-cancel'));

    await page.locator('#terminal-prepare').click();
    await page.waitForFunction(()=>window.loads===2);
    await page.evaluate(()=>window.rejectModel(Error('fixture failure')));
    await page.waitForFunction(()=>window.modelExits===2);
    assert.match(await page.locator('#terminal-model-status').innerText(),
      /fixture failure/);
    await page.getByRole('textbox',{name:'Terminal input'}).focus();
    await page.keyboard.type('-after-failure');
    await page.waitForFunction(()=>window.shellInput.includes('-after-failure'));
    assert.deepEqual(await page.evaluate(()=>[
      window.boots,window.shellCloses,window.modelFetches.length,
      window.modelFetches.every(url=>url.includes('.gguf')),
    ]),[1,0,2,true]);

    await page.locator('#terminal-stop').click();
    await page.waitForFunction(()=>window.shellCloses===1);
    await page.getByRole('button',{name:'Back to chat'}).click();
    assert.equal(await page.locator('#prompt').inputValue(),'Keep the Chat draft.');
    assert.equal((await runtimeValues(page)).model,'k2-onnx');
  });

test('optional model preparation and Linux boot have independent lifecycles',
  {timeout:20000}, async t => {
    const origin = await serveBrowserEntry(t, {
      capabilities:{version:'omp-read-1',terminal:true},offline:false,
      plugins:[{name:'terminal-prepare-independence',setup(b) {
        b.onResolve({filter:/terminal-(boot-assets\.js|model-runtime\.ts)$/},
          args=>({namespace:'isolated',path:args.path.includes('boot')
            ? 'package' : 'runtime'}));
        b.onResolve({filter:/guest-terminal-transport\.js$/},
          ()=>({namespace:'isolated',path:'guest'}));
        b.onResolve({filter:/^@wllama\/wllama$/},
          ()=>({namespace:'isolated',path:'model'}));
        b.onLoad({namespace:'isolated',filter:/.*/}, args=>({contents:{
          package:`
            export const terminalInstalled = async () => true;
            export async function loadTerminalBootAssets() { return {}; }`,
          runtime:`
            export const prepareTerminalWasm = async () => new Blob(['fake']);`,
          model:`
            export class Wllama {
              modelManager = {
                getModels: async () => [],
                getModelOrDownload: async ({url}, opts) => {
                  window.modelFetches.push(url);
                  window.modelSignal = opts.signal;
                  opts.progressCallback({loaded:25, total:100});
                  await new Promise(resolve=>window.finishTransfer=resolve);
                  return {url,size:666184064,validate:()=>'valid'};
                },
              };
              setCompat() {}
              async loadModel() {
                window.loads++;
                await new Promise(resolve=>window.resolveModel=resolve);
              }
              getChatTemplate() { return 'fixture'; }
              async exit() { window.modelExits++; }
            }`,
          guest:`
            export async function openGuestTerminal({getModel}) {
              window.boots++;
              window.resolveCurrentModel = getModel;
              return {
                write() {},
                resize() {},
                async close() { window.shellCloses++; },
              };
            }`,
        }[args.path]}));
      }}],
    });
    const browser = await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args:['--no-sandbox'],
    });
    t.after(()=>browser.close());
    const page = await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(5500);
    await page.addInitScript(()=>{
      window.boots = window.loads = window.shellCloses = window.modelExits = 0;
      window.modelFetches = [];
      window.showDirectoryPicker = async () => undefined;
      Object.defineProperty(navigator,'ml',
        {value:{createContext:async()=>({})}});
    });
    await page.goto(origin);
    await page.locator('#terminal-tab').click();
    await page.locator('#terminal-mode-linux').click();
    const start = page.locator('#terminal-start');
    const stop = page.locator('#terminal-stop');
    const prepare = page.locator('#terminal-prepare');
    await start.waitFor();

    // Linux starts first; preparation begins while Linux runs and survives Stop.
    await start.click();
    await page.waitForFunction(()=>window.boots===1);
    await page.locator('#terminal-inference > summary').click();
    await prepare.click();
    await page.waitForFunction(()=>window.modelFetches.length===1 &&
      window.finishTransfer);
    await stop.click();
    await page.waitForFunction(()=>window.shellCloses===1);
    await page.locator('#terminal-stop').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.modelSignal.aborted), false);

    // With preparation still held, Linux starts and stops again independently.
    await start.click();
    await page.waitForFunction(()=>window.boots===2);
    assert.equal(await page.evaluate(()=>{
      const model = window.resolveCurrentModel();
      return model === undefined || model === null;
    }), true);
    await stop.click();
    await page.waitForFunction(()=>window.shellCloses===2);
    assert.equal(await page.evaluate(()=>window.modelSignal.aborted), false);

    // Completing preparation makes the model available to the next guest.
    await page.evaluate(()=>window.finishTransfer());
    await page.waitForFunction(()=>window.loads===1 && window.resolveModel);
    await page.evaluate(()=>window.resolveModel());
    await page.waitForFunction(()=>Boolean(window.resolveCurrentModel()));
    await page.waitForFunction(()=>
      document.querySelector('#terminal-prepare').disabled);
    await prepare.waitFor({state:'visible'});
    await start.click();
    await page.waitForFunction(()=>window.boots===3);
    assert.equal(await page.evaluate(()=>Boolean(window.resolveCurrentModel())),
      true);
    assert.equal(await page.evaluate(()=>window.modelSignal.aborted), false);
    assert.equal(await page.evaluate(()=>window.shellCloses), 2);
  });
