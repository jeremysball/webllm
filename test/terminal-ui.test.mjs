import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openSettings, closeSettings } from './helpers/settings.mjs';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

// Real terminal presentation with a scripted, explicitly synthetic guest transport.
test('browser terminal emits keyboard input, decodes guest ANSI, fits and closes on demand', {timeout: 30000}, async t => {
  const serveApp = capabilities => serveBrowserEntry(t, { capabilities,
    offline: false,
    plugins: [{name: 'terminal-fixture', setup(builder) {
      builder.onResolve({filter: /^@wllama\/wllama$/}, () => ({path:'wllama',namespace:'fixture'}));
      builder.onResolve({filter: /guest-terminal-transport\.js$/}, () => ({path:'transport',namespace:'fixture'}));
      builder.onResolve({filter: /terminal-boot-assets\.js$/}, () =>
        ({path:'assets',namespace:'fixture'}));
      builder.onLoad({filter:/^assets$/,namespace:'fixture'}, () =>
        ({contents:`export async function loadTerminalBootAssets() {
          if (!window.allowTerminalPackage) throw Error('Install a Terminal package before starting Terminal.');
          return { fixture: true };
        }`}));
      builder.onLoad({filter:/^wllama$/,namespace:'fixture'}, () => ({contents:
        "export class Wllama { modelManager={getModelOrDownload:async()=>({})}; async loadModel(){window.terminalModelLoads=(window.terminalModelLoads||0)+1;} getChatTemplate(){return 'test';} }"}));
      builder.onLoad({filter:/^transport$/,namespace:'fixture'}, () => ({contents:
        "export async function openGuestTerminal({model,assets,signal,onState,onData}) {" +
        " if (!assets.fixture) throw Error('Package fixture not passed');" +
        " window.terminalFixture = {input:'',size:[],closed:false,model:Boolean(model)};" +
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
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { if (!window.showDirectoryPicker) window.showDirectoryPicker = async () => undefined; });
  await page.goto(url);
  await openSettings(page);
  if(process.env.CAPTURE_DIR) { await page.screenshot({path:process.env.CAPTURE_DIR+'/chat-960.png',fullPage:true}); await page.setViewportSize({width:390,height:844}); await page.screenshot({path:process.env.CAPTURE_DIR+'/chat-390.png',fullPage:true}); await page.setViewportSize({width:960,height:900}); }
  await page.locator('#model').selectOption('0.9B/1B-Q8_0');
  await closeSettings(page);
  await page.locator('#terminal-tab').click();
  assert.equal(await page.locator('#chat-form').isHidden(),true);
  assert.equal(await page.locator('#model').inputValue(),'0.9B/1B-Q8_0');
  assert.equal(await page.locator('#terminal-start').isHidden(),true);
  assert.match(await page.locator('#terminal-requirement').innerText(),/won’t start a download/);
  if(process.env.CAPTURE_DIR) {
    await page.screenshot({path:process.env.CAPTURE_DIR+'/terminal-preflight-960.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:process.env.CAPTURE_DIR+'/terminal-preflight-390.png',fullPage:true});
    await page.setViewportSize({width:960,height:900});
  }
  const preset=page.getByRole('button',{name:'Use K2 0.9B Q4 on CPU'});
  await preset.focus(); await page.keyboard.press('Enter');
  assert.equal(await page.locator('#model').inputValue(),'0.9B/1B-Q4_K_M');
  assert.equal(await page.locator('#terminal-start').evaluate(e=>e===document.activeElement),true);
  assert.equal(await page.locator('#terminal-requirement').isHidden(),true);
  assert.equal(await page.evaluate(()=>Boolean(window.terminalFixture)),false);
  assert.equal(await page.getByRole('button',{name:'Back to chat'}).getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('#terminal-clear').isHidden(),true);
  await page.locator('.terminal-help summary').click();
  assert.equal(await page.getByText(/Shell changes stay in Linux/).isVisible(),true);
  await page.locator('.terminal-help summary').click();
  assert.equal(await page.locator('#terminal-placeholder').isVisible(),true);
  await page.locator('#terminal-start').click();
  await page.getByText('Install a Terminal package before starting Terminal.',
    {exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.terminalModelLoads ?? 0),0);
  await page.evaluate(()=>{window.allowTerminalPackage=true;});
  await page.locator('#terminal-start').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent==='Linux is ready. Type omp to start the coding agent.');
  assert.equal(await page.locator('#model').isDisabled(),true);
  assert.doesNotMatch(await page.locator('#terminal-metrics').textContent(),/Type omp/);
  assert.equal(await page.locator('#terminal-screen .xterm-helper-textarea').count(),1);
  await page.keyboard.type('pwd');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('/tmp/workspace'));
  const result = await page.evaluate(() => window.terminalFixture);
  assert.equal(result.input,'pwd\r');
  assert.equal(result.model,true);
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
  assert.equal(await page.locator('#model').isDisabled(),true);
  await page.evaluate(() => window.releaseTerminalFixture());
  assert.equal(await page.evaluate(() => window.terminalFixture.closed),true);
  await page.waitForFunction(() => !document.querySelector('#model').disabled);
  assert.equal(await page.locator('#model').isDisabled(),false);
  await page.locator('#terminal-tab').click();
  assert.equal(await page.locator('#chat-form').isVisible(),true);
  assert.equal(await page.locator('#status').isHidden(),true);
  await openSettings(page);
  await page.locator('#model').selectOption('0.9B/1B-Q8_0');
  await page.locator('#backend').selectOption('gpu');
  await closeSettings(page);
  await page.locator('#terminal-tab').click();
  await page.getByRole('button',{name:'Use K2 0.9B Q4 on WebGPU'}).click();
  assert.equal(await page.locator('#backend').inputValue(),'gpu');
  assert.equal(await page.locator('#model').inputValue(),'0.9B/1B-Q4_K_M');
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
    assert.match(await tab.locator('#terminal-availability').innerText(),
      folder ? /does not list Terminal support/ : /secure desktop browser/);
    assert.ok(await tab.locator('#terminal-start').isHidden());
    assert.ok(await tab.locator('#terminal-preset').isHidden());
    assert.ok(await tab.locator('#terminal-project').isHidden());
    assert.equal(await tab.evaluate(() => window.terminalModelLoads || 0), 0);
    await tab.getByRole('button',{name:'Back to chat'}).click();
    assert.ok(await tab.locator('#chat-form').isVisible());
    await tab.close();
  }
});
