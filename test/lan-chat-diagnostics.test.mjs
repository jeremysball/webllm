import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {startCollector} from '../tools/benchmark-loop/server.mjs';
import {lanKey, open, seal} from '../public/lan-wire.js';
import {openSettings, closeSettings, selectRuntime, runtimeValues} from './helpers/settings.mjs';

// Run only in a disposable network namespace with this private address on lo.
const ip = process.env.LAN_DIAGNOSTICS_TEST_IP;
const privateText = 'diagnostics fixture secret';
const mirror = 'https://model.invalid/private/';
const files = ['model.onnx','tokenizer.json','tokenizer_config.json','model.test.weight']
  .map(path => ({path, bytes:2}));

async function fixtureBundle() {
  const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),
    contents:"import './public/components/ui.ts'; import './public/pwa.ts'; import './public/app.js';"},
    bundle:true, write:false, format:'esm', define:{__ONNX_FILES__:JSON.stringify(files),
      __INT4_PACK_WORKER_URL__:'"unused"'},
    plugins:[{name:'simulated-inference',setup(b) {
      b.onResolve({filter:/^(onnxruntime-web\/all|@huggingface\/tokenizers)$/}, args => ({path:args.path,namespace:'fixture'}));
      b.onLoad({filter:/tokenizers/,namespace:'fixture'},() => ({contents:`export class Tokenizer {
        encode(){return {ids:[100,101,102]}} decode(){return '</ifm|think_faster> fixture answer'}
      }`}));
      b.onLoad({filter:/onnxruntime/,namespace:'fixture'},() => ({contents:`
        export const env={wasm:{}};
        export class Tensor {constructor(_type,data){this.data=data;this.location='cpu'} dispose(){}}
        export const InferenceSession={async create(_graph,{executionProviders,externalData}) {
          const provider=executionProviders[0];
          if((provider!=='wasm'&&provider.deviceType!=='npu')||externalData.length!==1)
            throw Error('Invalid fixture setup');
          return {async release(){}, async run(){
            const f=window.fixture;
            const step=++f.steps;
            if(f.fail) throw Error('std::bad_alloc: diagnostics fixture secret');
            await new Promise(resolve=>setTimeout(resolve,f.slow?800:10));
            provider.context?.dispatch({devices:['cpu']},{},{});
            return {logits:new Tensor('float16',new Float16Array(step%3===0?[0,1,0]:[0,0,1]))};
          }};
        }};`}));
    }}],
  });
  return outputFiles[0].text;
}

async function until(read, predicate) {
  const limit = Date.now() + 8_000;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await pause(50);
  } while (Date.now() < limit);
  assert.fail('Timed out awaiting collector event: ' + JSON.stringify(value));
}

test('real Prepare and Chat controls send only opted-in encrypted diagnostic receipts',
  {skip:!ip,timeout:60_000}, async t => {
    const scratch = await mkdtemp(join(tmpdir(),'tabrun-lan-'));
    t.after(() => rm(scratch,{recursive:true,force:true}));
    const release = 'a'.repeat(64);
    const shell = (await readFile('public/index.html','utf8'))
      .replace(/<meta name="offline-release"[^>]*>/,'')
      .replace('</head>',`<meta name="offline-release" content="${release}"></head>`)
      .replace(/<script type="module"[^>]*><\/script>/g,'') + '<script type="module" src="/fixture.js"></script>';
    const js = await fixtureBundle();
    const app = createServer((req,res) => {
      if (req.url === '/') return res.writeHead(200,{'content-type':'text/html'}).end(shell);
      if (req.url === '/fixture.js') return res.writeHead(200,{'content-type':'text/javascript'}).end(js);
      if (req.url.endsWith('.jsep.wasm')) return res.end('fixture runtime');
      res.writeHead(404).end();
    });
    app.listen(0,'127.0.0.1');
    t.after(() => app.close());
    await once(app,'listening');
    const origin = 'http://127.0.0.1:' + app.address().port;
    const token = randomBytes(32).toString('hex'), secret = randomBytes(16).toString('hex');
    const key = await lanKey(secret);
    const {server,baseUrl} = await startCollector({enabled:true,port:8797,token});
    t.after(() => server.close());
    const addr = 'http://' + ip + ':8798';
    const relay = spawn(process.execPath,['tools/benchmark-loop/lan.mjs','serve'],{
      stdio:['ignore','pipe','inherit'],env:{...process.env,TABRUN_ORIGIN:origin,
        TABRUN_APP:origin,TABRUN_LAN_IP:ip,TABRUN_LAN_KEY:secret,WEBLLM_BENCH_TOKEN:token,
        TABRUN_RELEASE_FILE:join(scratch,'release')},
    });
    t.after(() => { if (relay.exitCode === null) relay.kill(); });
    await Promise.race([once(relay.stdout,'data'),once(relay,'exit').then(() => assert.fail('LAN receiver failed to start'))]);
    const events = async () => (await (await fetch(baseUrl+'/debug',{headers:{authorization:'Bearer '+token}})).json()).events;
    const packet = event => seal(key,'tabrun-request',{time:Date.now(),event});
    const post = body => fetch(addr+'/v1/link',{method:'POST',headers:{origin},body});
    const legacy = await packet({release,code:'connected',ms:0});
    const reply = await post(legacy);
    assert.equal(reply.status,200);
    assert.deepEqual(await open(key,'tabrun-reply:'+legacy.slice(0,24),await reply.text()),{release:null});
    assert.equal((await post(legacy)).status,403);
    assert.equal((await post('a'.repeat(1026))).status,413);
    const invalid = {release,code:'runtime',run:1,operation:'chat',phase:'failed',
      requested:'webnn',model:'fp16',ms:1,error:privateText};
    assert.equal((await post(await packet(invalid))).status,400);
    assert.equal((await fetch(baseUrl+'/debug',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify(invalid)})).status,400);
    for (const field of ['prompt','url','path','output','credential']) {
      assert.equal((await post(await packet({release,code:'connected',ms:0,[field]:privateText}))).status,400);
    }

    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),
      args:['--no-sandbox']});
    t.after(() => browser.close());
    const page = await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(8_000);
    await page.addInitScript(() => {
      window.fixture={steps:0};
      Object.defineProperty(navigator,'ml',{value:{async createContext(){return {dispatch(){},destroy(){}};}}});
    });
    let allowDownload = false, breakDelivery = false;
    const messages = [];
    page.on('request', req => { if (req.url().startsWith(addr)) messages.push(req); });
    await page.route(mirror+'**',route => allowDownload ? route.fulfill({body:'{}',
      headers:{'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'}}) : route.abort());
    await page.route(addr+'/**',route => breakDelivery ? route.abort() : route.continue());
    await page.goto(origin);
    await openSettings(page);
    await selectRuntime(page,{backend:'webnn',model:'k2-onnx'});
    assert.deepEqual(await runtimeValues(page),{backend:'webnn',model:'k2-onnx'});
    const modelSettings = page.locator('#model-settings');
    if (await modelSettings.getAttribute('open') === null) await modelSettings.locator('summary').first().click();
    await page.locator('#model-source-options > summary').click();
    await page.locator('#onnx-source').selectOption('mirror');
    await page.locator('#onnx-mirror').fill(mirror);
    const developer = () => page.locator('#settings-developer-tab').click();
    const general = () => page.locator('#settings-general-tab').click();
    const pair = async share => {
      await developer();
      await page.locator('#loop-lan').check();
      assert.equal(await page.locator('#loop-runtime').isChecked(),false);
      if (share) await page.locator('#loop-runtime').check();
      await page.locator('#loop-url').fill(addr);
      await page.locator('#loop-token').fill(secret);
      await page.locator('#loop-connect').click();
      await page.waitForFunction(() => document.querySelector('#loop-status').textContent.includes('acknowledged'));
    };
    const prepare = async () => {
      await general();
      await page.locator('#prepare-model').click();
      await page.waitForFunction(() => !document.querySelector('#prepare-model').disabled);
    };
    const send = async () => {
      await closeSettings(page);
      await page.locator('#prompt').fill(privateText);
      await page.locator('#chat-form button[type=submit]').click();
    };
    const settled = () => page.waitForFunction(() => !document.querySelector('#chat-form button[type=submit]').disabled);
    const disconnect = () => page.locator('#loop-stop').click();
    const event = (operation, phase, run = 0) => until(events, rows =>
      rows.some(row => row.operation === operation && row.phase === phase && row.run > run));

    await developer();
    await page.locator('#loop-lan').check();
    await page.locator('#loop-runtime').check();
    await page.locator('#loop-url').fill(addr);
    await page.locator('#loop-token').fill('bad-format');
    await page.locator('#loop-connect').click();
    await page.waitForFunction(() => /Could not start pairing/.test(document.querySelector('#loop-status').textContent));
    assert.equal(await page.locator('#loop-runtime').isEnabled(),true);
    assert.equal(await page.locator('#loop-runtime').isChecked(),false);

    await pair(false);
    await prepare();
    assert.match(await page.locator('#prepare-status').textContent(),/Could not finish/);
    await developer();
    await page.locator('#dev-test').click();
    const unshared = await until(events, rows => rows.filter(row => row.code === 'connected').length >= 3);
    assert.deepEqual(unshared.map(row => row.code),['connected','connected','connected']);
    await disconnect();

    await pair(true);
    await prepare();
    let rows = await event('prepare','failed');
    assert.equal(rows.find(row => row.operation === 'prepare' && row.phase === 'failed').error,'NetworkError');
    allowDownload = true;
    await prepare();
    assert.match(await page.locator('#prepare-status').textContent(),/cached on this device/);
    rows = await event('prepare','done');
    const prepared = rows.find(row => row.operation === 'prepare' && row.phase === 'done');
    for (const phase of ['cache-miss','download']) {
      await until(events, list => list.some(row => row.run === prepared.run && row.phase === phase));
    }
    await send();
    await settled();
    assert.match(await page.locator('#conversation').textContent(),/fixture answer/);
    rows = await event('chat','done');
    const done = rows.find(row => row.operation === 'chat' && row.phase === 'done');
    rows = await until(events, list => ['start','cache-check','cache-hit','load','prefill','first-token','decode','done']
      .every(phase => list.some(row => row.run === done.run && row.phase === phase)));
    assert.equal(done.observed,'cpu'); // Simulated graph placement differs from requested NPU.
    assert.equal(done.requested,'webnn');
    assert.equal(done.tokens,2);
    assert.ok(done.tokensPerSec > 0 && done.decodeMs > 0);
    assert.ok(done.firstTokenMs >= done.prefillMs && done.prefillMs > 0);
    const device = rows.find(row => row.code === 'device');
    assert.ok((device?.cores ?? 0) > 0);
    assert.equal(device.gpuUtilization,undefined);

    await page.evaluate(() => { fixture.fail=true; });
    await openSettings(page);
    await send(); await settled();
    rows = await event('chat','failed',done.run);
    assert.equal(rows.find(row => row.operation === 'chat' && row.phase === 'failed').error,'memory-allocation');
    await page.evaluate(() => { fixture.fail=false; fixture.slow=true; });
    await openSettings(page);
    await send();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Processing prompt'));
    await page.locator('#stop-chat').click(); await settled();
    await event('chat','cancelled',done.run);

    await openSettings(page);
    await page.locator('#app-status > summary').click();
    await page.evaluate(text => {
      const event = new Event('beforeinstallprompt');
      event.prompt = async () => { throw new Error(text); };
      window.dispatchEvent(event);
      window.dispatchEvent(new ErrorEvent('error',{message:text,filename:'https://file.invalid/private'}));
      window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection',{
        promise:Promise.resolve(),reason:new Error(text),
      }));
      console.warn(text);
    },privateText);
    await page.locator('#install-app').click();
    await until(events, list => ['page-error','rejection','app-console']
      .every(code => list.some(row => row.code === code)));
    assert.deepEqual((await events()).filter(row => row.code === 'app-console').map(row => row.warning),['install-prompt']);

    await openSettings(page);
    if (await modelSettings.getAttribute('open') === null) await modelSettings.locator('summary').first().click();
    await page.getByText('Device diagnostics',{exact:true}).click();
    await page.evaluate(() => { fixture.slow=false; });
    await page.locator('#run-webnn-benchmark').click();
    rows = await event('benchmark','done');
    const webnnBenchmark = rows.find(row => row.operation === 'benchmark' && row.phase === 'done');
    assert.ok(webnnBenchmark.decodeMs > 0);
    assert.equal(webnnBenchmark.observed,'cpu');
    await selectRuntime(page,{backend:'onnx-cpu',model:'k2-onnx'});
    await page.locator('#run-webnn-benchmark').click();
    rows = await event('benchmark','done',webnnBenchmark.run);
    const cpuBenchmark = rows.find(row => row.operation === 'benchmark' && row.run > webnnBenchmark.run && row.phase === 'done');
    assert.equal(cpuBenchmark.requested,'onnx-cpu');
    assert.equal(cpuBenchmark.observed,'cpu');
    await selectRuntime(page,{backend:'webnn',model:'k2-onnx'});

    await developer();
    assert.match(await page.locator('#dev-events').textContent(), /GPU\/NPU utilization unknown/);
    assert.match(await page.locator('#dev-events').textContent(), /differs from request/);
    breakDelivery = true;
    await page.evaluate(() => { fixture.steps=0; });
    await send(); await settled();
    assert.match(await page.locator('#status').textContent(),/Generation complete/);
    await page.waitForFunction(() => [...document.querySelectorAll('#dev-events li')]
      .some(item => /chat #\d+ · done.*Failed$/.test(item.textContent)));
    await openSettings(page);
    await developer();
    await page.evaluate(text => {
      for (let i = 0; i < 64; i++) window.dispatchEvent(new ErrorEvent('error',{message:text}));
    },privateText);
    await page.waitForFunction(() => document.querySelector('#dev-note').textContent.includes('queue full'));
    await disconnect();
    assert.equal(await page.locator('#loop-runtime').isChecked(),false);
    const before = messages.length;
    assert.ok(before > 15);
    await page.evaluate(() => { fixture.steps=0; });
    await send(); await settled();
    assert.match(await page.locator('#status').textContent(),/Generation complete/);
    assert.equal(messages.length,before);
    for (const req of messages) {
      assert.equal(req.url(),addr+'/v1/link');
      assert.equal(req.headers().authorization,undefined);
      assert.match(req.postData(),/^[a-f0-9]{56,1024}$/);
    }
    const serialized = JSON.stringify(await events());
    for (const forbidden of [secret, token, privateText, mirror, 'fixture answer','model.test.weight','std::bad_alloc','file.invalid']) {
      assert.equal(serialized.includes(forbidden),false);
    }
    console.log('Verified legacy pairing, opt-in, FP16 preparation and Chat success/failure/stop, benchmark, privacy and local delivery failure (simulated inference).');
  });
