import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import {
  openSettings, closeSettings, selectRuntime, runtimeValues,
  runtimeModelDisabled,
} from './helpers/settings.mjs';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

// Real terminal presentation with a scripted, explicitly synthetic guest transport.
test('browser terminal emits keyboard input, decodes guest ANSI, fits and closes on demand', {timeout: 30000}, async t => {
  const serveApp = capabilities => serveBrowserEntry(t, { capabilities,
    offline: false,
    plugins: [{name: 'terminal-fixture', setup(builder) {
      builder.initialOptions.define.__ONNX_FILES__ =
        JSON.stringify([{path: 'model.onnx', bytes: 4}]);
      builder.onResolve({filter: /^@wllama\/wllama$/}, () => ({path:'wllama',namespace:'fixture'}));
      builder.onResolve({filter: /guest-terminal-transport\.js$/}, () => ({path:'transport',namespace:'fixture'}));
      builder.onResolve({filter: /terminal-boot-assets\.js$/}, () =>
        ({path:'assets',namespace:'fixture'}));
      builder.onLoad({filter:/^assets$/,namespace:'fixture'}, () =>
        ({contents:`export const terminalInstalled = async () =>
          Boolean(window.allowTerminalPackage);
        export async function loadTerminalBootAssets() {
          if (!window.allowTerminalPackage) throw Error('Install a Terminal package before starting Terminal.');
          return { fixture: true };
        }`}));
      builder.onLoad({filter:/^wllama$/,namespace:'fixture'}, () => ({contents:
        `export class Wllama {
          constructor() { window.modelInstances++; }
          modelManager = {
            getModels: async () => [],
            downloadModel: async ({url}) => {
              window.requestedGGUF = url;
              return {url, size: 666184064, validate: () => 'valid'};
            },
          };
          loadModel() {
            return new Promise((resolve, reject) => {
              window.finishLoad = resolve;
              window.failLoad = () => reject(Error('fixture load failed'));
            });
          }
          async exit() {}
          getChatTemplate() { return 'fixture'; }
        }`}));
      builder.onLoad({filter:/^transport$/,namespace:'fixture'}, () => ({contents:
        "export async function openGuestTerminal({getModel,assets,onState,onData}) {" +
        " if (!assets.fixture) throw Error('Package fixture not passed');" +
        " window.terminalFixture = {input:'',size:[],closed:false,model:Boolean(getModel())};" +
        " onState({phase:'ready',message:'Fixture ready'}); onData('\\x1b[36mguest fixture\\x1b[0m $ ');" +
        " return { write(data){window.terminalFixture.input+=data; onData(data==='\\r'?'\\r\\n/tmp/workspace\\r\\n$ ':data);}," +
        " resize(cols,rows){window.terminalFixture.size.push([cols,rows]);}, close(){return new Promise(resolve=>window.releaseTerminalFixture=()=>{window.terminalFixture.closed=true;resolve();});} };" +
        " }"}));
    } }],
  });
  const url = await serveApp({ version: 'omp-read-1', terminal: true });
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({serviceWorkers:'block',viewport:{width:960,height:900}});
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.showDirectoryPicker ??= async () => undefined;
    Object.defineProperty(navigator, 'ml',
      {value: {createContext: async () => ({})}});
    Object.defineProperty(navigator, 'gpu',
      {value: {requestAdapter: async () => ({})}});
    window.modelInstances = 0;
  });
  await page.goto(url);
  await page.locator('#prompt').fill('Keep this Chat draft.');
  await page.evaluate(async () => {
    const cache = await caches.open('k2-onnx-export-v1');
    await cache.put('./.onnx-cache/public/4/model.onnx', new Response('onnx'));
    const version = 'f'.repeat(64);
    const meta = document.createElement('meta');
    meta.name = 'gguf-runtime-version';
    meta.content = version;
    document.head.append(meta);
    const runtimes = await caches.open('k2-horizon-runtimes:/wllama/');
    await runtimes.put(`./runtime/wasm/wllama.wasm?version=${version}`,
      new Response('synthetic wasm'));
  });
  await openSettings(page);
  if(process.env.CAPTURE_DIR) { await page.screenshot({path:process.env.CAPTURE_DIR+'/chat-960.png',fullPage:true}); await page.setViewportSize({width:390,height:844}); await page.screenshot({path:process.env.CAPTURE_DIR+'/chat-390.png',fullPage:true}); await page.setViewportSize({width:960,height:900}); }
  await selectRuntime(page, {model: 'k2-onnx'});
  await page.locator('#prepare-model').click();
  await page.getByText('K2 Horizon 0.9B FP16 is cached on this device.')
    .waitFor();
  await closeSettings(page);
  await page.locator('#terminal-tab').click();
  await page.locator('#terminal-mode-linux').click();
  assert.equal(await page.locator('#chat-form').isHidden(),true);
  assert.equal((await runtimeValues(page)).backend, 'webnn');
  assert.equal(await page.locator('#terminal-start').isHidden(),true);
  await page.getByRole('button', {name: 'Install Linux package'}).waitFor();
  if(process.env.CAPTURE_DIR) {
    await page.screenshot({path:process.env.CAPTURE_DIR+'/terminal-preflight-960.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:process.env.CAPTURE_DIR+'/terminal-preflight-390.png',fullPage:true});
    await page.setViewportSize({width:960,height:900});
  }
  await page.locator('#terminal-packages-settings').click();
  await page.getByRole('button', {name: /Download and install.*from GitHub/i}).waitFor();
  await page.getByRole('button', {name: 'Import Terminal ZIP'}).waitFor();
  await page.getByRole('dialog', {name: 'Terminal installer'}).waitFor();
  await page.locator('#settings-close').click();
  assert.equal(await page.evaluate(()=>Boolean(window.terminalFixture)),false);
  assert.equal(await page.getByRole('button',{name:'Back to chat'}).getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('#terminal-clear').isHidden(),true);
  await page.locator('.terminal-help summary').click();
  assert.equal(await page.getByText(/Shell changes stay in Linux/).isVisible(),true);
  await page.locator('.terminal-help summary').click();
  await page.evaluate(() => {
    window.allowTerminalPackage = true;
    document.dispatchEvent(new Event('terminal-package-change'));
  });
  await page.locator('#terminal-start').click();
  await page.getByText('Linux is ready.', {exact: true}).waitFor();
  assert.equal(await runtimeModelDisabled(page),true);
  assert.doesNotMatch(await page.locator('#terminal-metrics').textContent(),/Type omp/);
  assert.equal(await page.locator('#terminal-screen .xterm-helper-textarea').count(),1);
  await page.keyboard.type('pwd');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('/tmp/workspace'));
  const result = await page.evaluate(() => window.terminalFixture);
  assert.equal(result.input,'pwd\r');
  assert.equal(result.model, false);
  assert.equal(await page.evaluate(() => window.modelInstances), 0);
  await page.getByRole('link', {name:'Tabrun', exact:true}).press('Enter');
  assert.equal(await page.locator('#prompt').inputValue(), 'Keep this Chat draft.');
  await page.locator('#terminal-tab').click();
  assert.equal(await page.locator('#terminal-mode-linux').isChecked(), true);
  assert.match(await page.locator('.xterm-rows').textContent(), /tmp[/]workspace/);
  await page.getByLabel('Terminal input').focus();
  await page.keyboard.type('continued');
  await page.waitForFunction(() => window.terminalFixture.input.endsWith('continued'));
  await page.locator('#terminal-inference summary').click();
  for (const outcome of ['cancel', 'fail', 'ready']) {
    await page.locator('#terminal-prepare').click();
    await page.waitForFunction(() => typeof window.finishLoad === 'function');
    assert.match(await page.evaluate(() => window.requestedGGUF),
      /K2-Horizon-1B-Q4_K_M\.gguf$/);
    await page.getByLabel('Terminal input').focus();
    await page.keyboard.type(outcome);
    await page.waitForFunction(word =>
      document.querySelector('.xterm-rows').textContent.includes(word),
    outcome);
    if (outcome === 'cancel') await page.locator('#terminal-cancel').click();
    await page.evaluate(mode => {
      if (mode === 'fail') window.failLoad();
      else window.finishLoad();
      delete window.finishLoad;
    }, outcome);
    await page.getByText({
      cancel: 'Model preparation canceled.',
      fail: 'OMP unavailable: fixture load failed',
      ready: 'K2 Q4 is ready for OMP.',
    }[outcome], {exact: true}).waitFor();
    assert.equal((await runtimeValues(page)).model, 'k2-onnx');
    assert.equal(await page.locator('#prompt').inputValue(),
      'Keep this Chat draft.');
  }
  await page.getByLabel('Terminal input').focus();
  assert.ok(result.size[0][0]>20);
  assert.equal(await page.locator('.xterm-rows').textContent().then(s => s.includes(String.fromCharCode(27))),false);
  if(process.env.CAPTURE_DIR) await page.screenshot({path:process.env.CAPTURE_DIR+'/terminal-960.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(initial => window.terminalFixture.size.some(([c])=>c<initial),result.size[0][0]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth));
  if(process.env.CAPTURE_DIR) await page.screenshot({path:process.env.CAPTURE_DIR+'/terminal-390.png',fullPage:true});
  await page.keyboard.press('Shift+Escape');
  assert.equal(await page.locator('#terminal-stop').evaluate(node=>node===document.activeElement),true);
  await page.locator('#terminal-stop').click();
  await page.waitForFunction(() => Boolean(window.releaseTerminalFixture));
  assert.equal(await runtimeModelDisabled(page),true);
  await page.evaluate(() => window.releaseTerminalFixture());
  assert.equal(await page.evaluate(() => window.terminalFixture.closed),true);
  await page.waitForFunction(() => {
    const select = document.querySelector('webllm-runtime-picker')
      ?.shadowRoot?.querySelector('wa-select[label="Model"]');
    return select && !select.disabled;
  });
  assert.equal(await runtimeModelDisabled(page),false);
  await page.locator('#terminal-tab').click();
  assert.equal(await page.locator('#chat-form').isVisible(),true);
  assert.equal(await page.locator('#status').isHidden(),true);
  assert.equal(await page.locator('#prompt').inputValue(),
    'Keep this Chat draft.');
  assert.equal((await runtimeValues(page)).backend, 'webnn');
  assert.deepEqual(errors,[]);
  const alternate = [
    { capabilities: null, folder: true },
    { capabilities: { version: 'omp-read-2', terminal: true }, folder: true },
    { capabilities: { version: 'omp-read-1', terminal: false }, folder: true },
    { capabilities: { version: 'omp-read-1', terminal: true }, folder: false },
  ];
  for (const { capabilities, folder } of alternate) {
    const alternateURL = await serveApp(capabilities);
    const tab = await browser.newPage({ serviceWorkers: 'block' });
    await tab.addInitScript(available => {
      Object.defineProperty(window, 'showDirectoryPicker', {
        value: available ? async () => undefined : undefined,
      });
    }, folder);
    await tab.goto(alternateURL);
    await tab.locator('#terminal-tab').click();
    await tab.locator('#terminal-mode-linux').click();
    assert.match(await tab.locator('#terminal-availability').innerText(),
      folder ? /does not list Terminal support/ : /secure desktop browser/);
    assert.ok(await tab.locator('#terminal-start').isHidden());
    assert.ok(await tab.locator('#terminal-packages-settings').isHidden());
    assert.ok(await tab.locator('#terminal-project').isHidden());
    assert.equal(await tab.evaluate(() => window.terminalModelLoads || 0), 0);
    await tab.getByRole('button',{name:'Back to chat'}).click();
    assert.ok(await tab.locator('#chat-form').isVisible());
    await tab.close();
  }
});
