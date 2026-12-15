import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {models} from '../public/model-catalog.js';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {decodeQR} from 'qr/decode.js';
import {openSettings} from './helpers/settings.mjs';

const chrome = process.env.CHROMIUM_PATH;
const sel = name => '#testing-' + name;
const field = (page, name) => page.locator(sel(name));
const click = (page, name) => field(page, name).click();
const fill = (page, value) => field(page, 'incoming').fill(value);
const code = page => field(page, 'outgoing').inputValue();
async function status(page, expected, name = 'state', timeout = 5000) {
  await page.waitForFunction(
    ([selector, text]) => document.querySelector(selector)?.textContent.includes(text), [sel(name), expected], {timeout})
    .catch(async error => assert.fail(`Expected ${expected}; saw ${await field(page,name).textContent()}. ${error.message}`));
}

async function scan(page) {
  await click(page, 'show-qr');
  await field(page,'qr').waitFor();
  const pixels = await field(page, 'qr').evaluate(canvas => ({width:canvas.width, height:canvas.height,
    data:[...canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data]}));
  return decodeQR({...pixels, data:Uint8ClampedArray.from(pixels.data)});
}

async function openPanel(page, url) {
  await page.goto(url);
  await openSettings(page);
  await page.locator('#settings-developer-tab').click();
}

const cachedFixture = process.env.TABRUN_TEST_GGUF;
test('static PWA pairs by manual or QR handoff and runs only approved fixed tests', {skip:!chrome,timeout:100_000}, async t => {
  const exchanges = [];
  const model = models.find(entry => entry.id === '0.9B/1B-Q4_K_M');
  let seed;
  if (cachedFixture) {
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(cachedFixture)) hash.update(bytes);
    assert.equal(hash.digest('hex'),model.artifactSha256);
    const script = await build({stdin:{contents:`
      import {CacheManager} from '@wllama/wllama';
      export async function seed(model) {
        const cache = new CacheManager();
        const file = await fetch('./public-fixture.gguf');
        if (!file.ok) throw new Error('Public fixture is missing');
        await cache.write(await cache.getNameFromURL(model.url),file.body,
          {originalURL:model.url,originalSize:model.bytes,etag:model.artifactSha256});
      }`,resolveDir:process.cwd()}, bundle:true,write:false,format:'esm',logLevel:'silent'});
    seed = script.outputFiles[0].contents;
  }
  const server = createServer(async (req,res) => {
    exchanges.push(req.url);
    const path = new URL(req.url,'http://localhost').pathname;
    if (path === '/wllama/redirect/') return res.writeHead(302,{location:'/wllama/redirect-target/'}).end();
    if (!path.startsWith('/wllama/') || path.includes('%')) return res.writeHead(404).end();
    const file = path === '/wllama/' ? 'index.html' : path.slice('/wllama/'.length);
    res.setHeader('cross-origin-opener-policy','same-origin');
    res.setHeader('cross-origin-embedder-policy','require-corp');
    if (seed && file === 'test-cache.js') return res.writeHead(200,{'content-type':'text/javascript'}).end(seed);
    if (seed && file === 'public-fixture.gguf') {
      res.writeHead(200,{'content-type':'application/octet-stream','content-length':model.bytes});
      try { await pipeline(createReadStream(cachedFixture),res); } catch { res.destroy(); }
      return;
    }
    try {
      const bytes = await readFile(new URL('../dist/' + file,import.meta.url));
      const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' :
        file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      res.writeHead(200,{'content-type':type}).end(bytes);
    } catch { res.writeHead(404).end(); }
  }).listen(0,'127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  const url = `http://127.0.0.1:${server.address().port}/wllama/`;
  const browser = await chromium.launch({executablePath:chrome,args:['--no-sandbox']});
  t.after(() => browser.close());
  const laptop = await browser.newPage();
  const sisyphus = await browser.newPage();
  for (const page of [laptop,sisyphus]) {
    page.setDefaultTimeout(5_000);
    await page.addInitScript(() => {
      const Native = window.RTCPeerConnection;
      window.testPeers = [];
      window.RTCPeerConnection = class extends Native {
        constructor(...args) { super(...args); window.testPeers.push(this); }
      };
    });
    await openPanel(page,url);
  }
  assert.equal(await field(laptop,'start').count(),1,'Developer has a laptop-initiated testing session');
  const phone = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  phone.setDefaultTimeout(5_000);
  await openPanel(phone,url);
  assert.equal(await field(phone,'relay').count(),1,'The phone has an offline QR relay.');

  async function relayQr(source,value) {
    assert.equal(await scan(source),value);
    const image = await field(source,'qr').evaluate(canvas => canvas.toDataURL());
    await phone.evaluate(value => {
      navigator.mediaDevices.getUserMedia = async () => {
        const picture = new Image();
        picture.src = value;
        await picture.decode();
        const canvas = document.createElement('canvas');
        canvas.width = picture.width;
        canvas.height = picture.height;
        canvas.getContext('2d').drawImage(picture,0,0);
        return canvas.captureStream(15);
      };
    },image);
    await click(phone,'relay');
    await click(phone,'scan');
    await status(phone,'QR ready to relay');
    assert.equal(await code(phone),value);
    assert.equal(await field(phone,'camera').evaluate(video => video.srcObject),null);
    await click(phone,'disconnect');
  }

  async function pair(method) {
    await click(laptop,'start');
    await status(laptop,'Invitation ready');
    await click(sisyphus,'join');
    const invitation = await code(laptop);
    if (method === 'QR') await relayQr(laptop,invitation);
    await fill(sisyphus,invitation);
    await click(sisyphus,'exchange');
    await status(sisyphus,'Answer ready');
    const answer = await code(sisyphus);
    if (method === 'QR') await relayQr(sisyphus,answer);
    await fill(laptop,answer);
    await click(laptop,'exchange');
    try { await status(laptop,'Compare'); }
    catch (error) {
      for (const page of [laptop,sisyphus]) console.error(await page.evaluate(() => window.testPeers.map(peer => ({
        connection:peer.connectionState, ice:peer.iceConnectionState,
        candidates:peer.localDescription?.sdp.split('\r\n').filter(line => line.startsWith('a=candidate:')).length,
      }))));
      throw error;
    }
    await status(sisyphus,'Waiting for laptop');
    const identity = await field(sisyphus,'identity').textContent();
    assert.match(identity,/^[a-f0-9]{4}( [a-f0-9]{4}){7}$/);
    assert.equal(await field(laptop,'identity').textContent(),identity);
    assert.equal(await field(sisyphus,'run').isEnabled(),false);
    assert.ok(exchanges.includes('/wllama/'));
    assert.equal(exchanges.some(path => path.includes('?') || path.includes(invitation) || path.includes(answer)),false);
    return answer;
  }

  const rejected = await pair('manual');
  await click(laptop,'reject');
  await status(sisyphus,'Disconnected');
  await click(laptop,'start');
  await status(laptop,'Invitation ready');
  await fill(laptop,rejected);
  await click(laptop,'exchange');
  await status(laptop,'not for this invitation','fault');
  await click(laptop,'disconnect');

  await laptop.clock.install();
  await click(laptop,'start');
  await status(laptop,'Invitation ready');
  await laptop.clock.fastForward(120_000);
  await status(laptop,'Invitation expired');
  await laptop.clock.setSystemTime(await sisyphus.evaluate(() => Date.now()));

  await pair('QR');
  await click(laptop,'approve');
  await status(sisyphus,'Approved');
  assert.equal(await field(sisyphus,'operation').locator('option').count(),1,
    'only the default benchmark is authorized without additional consent');
  await click(sisyphus,'run');
  await status(sisyphus,'SHA-256 · 64 MiB', 'result');

  // Hold just one real request until after Pause/Resume. The old authorization
  // must not execute even though the transport and invitation are the same.
  await sisyphus.evaluate(() => {
    const proto = RTCDataChannel.prototype, send = proto.send;
    proto.send = function (message) {
      if (JSON.parse(message).type !== 'run') return send.call(this,message);
      proto.send = send;
      window.releaseTestingRequest = () => send.call(this,message);
    };
  });
  await click(sisyphus,'run');
  await click(laptop,'pause');
  await status(sisyphus,'Paused');
  assert.equal(await field(sisyphus,'run').isEnabled(),false);
  await click(laptop,'pause');
  await status(sisyphus,'Approved');
  await sisyphus.evaluate(() => window.releaseTestingRequest());
  await status(sisyphus,'Canceled','result');

  // Drive only the transport notifications; SCTP is otherwise a real,
  // unmocked connection. This checks the same-channel policy, not ICE recovery.
  for (const page of [laptop,sisyphus]) {
    await page.evaluate(() => {
      const last = window.testPeers.at(-1);
      Object.defineProperty(last,'connectionState',{configurable:true,value:'disconnected'});
      last.dispatchEvent(new Event('connectionstatechange'));
    });
    await status(page,'Connection interrupted');
  }
  assert.equal(await field(sisyphus,'run').isEnabled(),false);
  for (const page of [laptop,sisyphus]) {
    await page.evaluate(() => {
      const last = window.testPeers.at(-1);
      delete last.connectionState;
      last.dispatchEvent(new Event('connectionstatechange'));
    });
  }
  await status(sisyphus,'Approved');
  await click(sisyphus,'run');
  await status(sisyphus,'SHA-256 · 64 MiB','result');

  await laptop.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    // Make a single native operation long enough for SCTP to deliver Cancel.
    crypto.subtle.digest = async (algorithm, input) => {
      if (input.byteLength === 1024 * 1024) {
        delete crypto.subtle.digest;
        await new Promise(resolve => setTimeout(resolve,700));
      }
      return digest(algorithm,input);
    };
  });
  await sisyphus.evaluate(() => {
    document.querySelector('#testing-run').click();
    document.querySelector('#testing-cancel').click();
  });
  await status(sisyphus,'Canceled', 'result');
  await click(laptop,'disconnect');
  await status(sisyphus,'Disconnected');
  assert.equal(await field(sisyphus,'run').isEnabled(),false);

  await pair('manual');
  assert.equal(await field(laptop,'inference-scope').isChecked(),false);
  await field(laptop,'inference-scope').check();
  await click(laptop,'approve');
  await status(sisyphus,'Approved');
  assert.deepEqual(await field(sisyphus,'operation').locator('option').evaluateAll(
    options => options.map(option => option.value)), ['benchmark','inference']);
  await field(sisyphus,'operation').selectOption('inference');
  const plan = {version:1,fixture:'arithmetic',variants:[{}]};
  await status(laptop,'Approved');
  await field(sisyphus,'inference-plan').fill(JSON.stringify(plan));
  await sisyphus.evaluate(() => {
    const proto = RTCDataChannel.prototype, send = proto.send;
    proto.send = function (raw) {
      const packet = JSON.parse(raw);
      if (packet.type === 'alive') return;
      if (packet.type !== 'run') return send.call(this,raw);
      window.restoreTestingHeartbeat = () => {
        proto.send = send;
        send.call(this,raw);
      };
    };
  });
  await click(sisyphus,'run');
  await laptop.clock.fastForward(5000);
  await status(laptop,'Waiting for controller heartbeat');
  await status(sisyphus,'Canceled','result');
  await sisyphus.evaluate(() => window.restoreTestingHeartbeat());
  await status(laptop,'Approved');
  assert.equal(await field(laptop,'result').textContent(),'',
    'the pre-interruption run cannot execute after heartbeat recovery');
  await field(sisyphus,'inference-plan').fill(JSON.stringify({...plan, fixture:'file:///private'}));
  await click(sisyphus,'run');
  await status(sisyphus,'Invalid inference plan','result');
  await sisyphus.evaluate(() => {
    const proto = RTCDataChannel.prototype, send = proto.send;
    proto.send = function (raw) {
      const packet = JSON.parse(raw);
      if (packet.type !== 'run') return send.call(this,raw);
      proto.send = send;
      packet.plan.variants[0].threads = 4000;
      return send.call(this,JSON.stringify(packet));
    };
  });
  await field(sisyphus,'inference-plan').fill(JSON.stringify(plan));
  await click(sisyphus,'run');
  await status(sisyphus,'Test failed','result');
  assert.equal(await field(sisyphus,'inference-receipt').inputValue(),'');
  await field(sisyphus,'inference-plan').fill(JSON.stringify(plan));
  await click(sisyphus,'run');
  await status(sisyphus,'Inference failed','result');
  const report = JSON.parse(await field(sisyphus,'inference-receipt').inputValue());
  assert.equal(report.runs[0].error,'model-not-cached');
  assert.equal(report.runs[0].timing,undefined,'a cache miss produces no inference measurements');
  if (cachedFixture) {
    await laptop.evaluate(async model => {
      const {seed} = await import('./test-cache.js');
      await seed(model);
    },model);
    const realPlan = {...plan,variants:[{threads:2,context:1024,batch:32,maxTokens:16}]};
    await field(sisyphus,'inference-plan').fill(JSON.stringify(realPlan));
    await click(sisyphus,'run');
    await status(sisyphus,'Inference finished','result');
    const real = JSON.parse(await field(sisyphus,'inference-receipt').inputValue());
    const run = real.runs[0];
    assert.equal(run.error,undefined,JSON.stringify(real));
    assert.equal(real.model.pinSha256,model.artifactSha256);
    assert.equal(run.cache,'hit-size-checked');
    assert.equal(run.applied.threads,2);
    assert.equal(run.applied.context,1024);
    assert.equal(run.applied.batch,32);
    assert.equal(run.placement.device,'cpu');
    assert.equal(run.reference.expected,'4');
    assert.equal(typeof run.reference.matches,'boolean');
    assert.ok(run.tokens.generated > 0);
    assert.ok(run.timing.ttftMs > 0);
    assert.ok(run.timing.decodeMs > 0);
    console.log('Isolated cached inference evidence:',JSON.stringify(real));

    await field(sisyphus,'inference-plan').fill(JSON.stringify({...plan, fixture:'sequence'}));
    await click(sisyphus,'run');
    await laptop.waitForFunction(() => document.querySelector('#testing-banner').textContent.includes('Cached Chat inference running'));
    await click(sisyphus,'cancel');
    await status(sisyphus,'Canceled','result');
    assert.equal(await field(sisyphus,'inference-receipt').inputValue(),'');
    await field(sisyphus,'inference-plan').fill(JSON.stringify({...plan,fixture:'omp-tool'}));
    await click(sisyphus,'run');
    await status(sisyphus,'Inference finished','result',35_000);
    const omp = JSON.parse(await field(sisyphus,'inference-receipt').inputValue());
    assert.equal(omp.runs[0].error,undefined,JSON.stringify(omp));
    assert.equal(omp.runs[0].parity.done,true);
    assert.equal(omp.runs[0].parity.parity,true,JSON.stringify(omp.runs[0].parity));
    console.log('Isolated cached OMP evidence:',JSON.stringify(omp));
    assert.equal(exchanges.filter(path => path === '/wllama/public-fixture.gguf').length,1,
      'only test setup accessed the weights via HTTP');
    await laptop.evaluate(() => Object.defineProperty(navigator,'deviceMemory',{configurable:true,value:2}));
    await field(sisyphus,'inference-plan').fill(JSON.stringify(plan));
    await click(sisyphus,'run');
    await status(sisyphus,'Inference failed','result');
    assert.equal(JSON.parse(await field(sisyphus,'inference-receipt').inputValue()).error,'device-memory-floor');
    await laptop.evaluate(() => { delete navigator.deviceMemory; });
  }
  await click(laptop,'disconnect');
  await status(sisyphus,'Disconnected');

  if (cachedFixture) {
    const temporary = await mkdtemp(join(tmpdir(),'tabrun-controller-'));
    t.after(() => rm(temporary,{recursive:true,force:true}));
    const planFile = join(temporary,'plan.json'), traceFile = join(temporary,'trace.json');
    await writeFile(planFile,JSON.stringify({version:1,fixture:'sequence',repetitions:2,orderSeed:81,
      variants:[{threads:1,context:512,maxTokens:12},{threads:2,context:512,maxTokens:12}]}),{mode:0o600});
    const redirect = spawn(process.execPath,['scripts/tabrun-inference.mts','inventory','--origin',url+'redirect/'],
      {stdio:'ignore'});
    assert.equal((await once(redirect,'close'))[0],1);
    assert.ok(exchanges.includes('/wllama/redirect/'));
    assert.ok(!exchanges.includes('/wllama/redirect-target/'),'the CLI never follows preview redirects');
    async function cliSession(command,fileFlag,filePath,tracePath) {
      await click(laptop,'start');
      await status(laptop,'Invitation ready');
      const invitation = await code(laptop);
      const cliArgs = ['scripts/tabrun-inference.mts',command,'--origin',process.env.TABRUN_CLI_ORIGIN || url,
        fileFlag,filePath,'--trace-out',tracePath,'--handoff-fd','3','--timeout-ms','40000'];
      const prefix = process.env.TABRUN_CLI_NETNS ? ['--net='+process.env.TABRUN_CLI_NETNS,'--',process.execPath] : [];
      const ctl = spawn(prefix.length ? 'nsenter' : process.execPath,[...prefix,...cliArgs],
        {stdio:['pipe','pipe','pipe','pipe'],env:{...process.env,DEBUG:'pw:api,pw:protocol'}});
      t.after(() => ctl.kill());
      const closed = once(ctl,'close');
      let stdout = '', stderr = '', handoff = '';
      ctl.stdout.on('data',chunk => { stdout += chunk; });
      ctl.stderr.on('data',chunk => { stderr += chunk; });
      const answered = new Promise(resolve => ctl.stdio[3].on('data',chunk => {
        handoff += chunk;
        if (handoff.includes('\n')) resolve(JSON.parse(handoff));
      }));
      ctl.stdin.end(invitation+'\n');
      const {answer,identity} = await Promise.race([answered,closed.then(([exit]) => {
        throw new Error(`Controller exited before handoff: ${exit}`);
      })]);
      await fill(laptop,answer);
      await click(laptop,'exchange');
      await status(laptop,'Compare');
      assert.equal(await field(laptop,'identity').textContent(),identity);
      await field(laptop,'inference-scope').check();
      await click(laptop,'approve');
      const [exit] = await closed;
      assert.ok(![stdout,stderr].some(out => out.includes(invitation) || out.includes(answer)),
        'no pairing codes go into normal output, even with Playwright debug enabled');
      assert.equal(exit,0,'CLI did not finish the approved plan');
      await status(laptop,'Disconnected');
      return stdout;
    }
    await cliSession('session','--plan-file',planFile,traceFile);
    const {receipt} = JSON.parse(await readFile(traceFile,'utf8'));
    assert.equal(receipt.runs.length,4);
    assert.equal(receipt.pairs.length,2);
    for (const run of receipt.runs) {
      assert.ok(run.timing.ttftMs > 0,JSON.stringify(run));
      assert.ok(run.tokens.generated > 1);
      assert.ok(run.timing.decodeTokensPerSecond > 0);
    }
    const replay = await cliSession('replay','--trace-file',traceFile,join(temporary,'replay.json'));
    assert.match(replay,/kind: replay-minus-baseline/);
    assert.match(replay,/uncomparedRuns: 0/);
    console.log('CLI completed and replayed a real cached-model, four-run sweep via private FD handoff.');
  }

  await pair('manual');
  await field(laptop,'fixture-scope').check();
  await click(laptop,'approve');
  await status(sisyphus,'Approved');
  for (const [id,label] of [['model-setup','Model setup'],['chat','Chat'],['omp','OMP provider'],['ui','UI']]) {
    await field(sisyphus,'operation').selectOption(id);
    await click(sisyphus,'run');
    await status(sisyphus,`${label} fixture passed`,'result');
  }
  await openPanel(laptop,url);
  await status(laptop,'Disconnected');
  await status(sisyphus,'Disconnected');
  assert.equal(await field(sisyphus,'run').isEnabled(),false);

  await pair('manual');
  await field(laptop,'inference-scope').check();
  await click(laptop,'approve');
  await status(sisyphus,'Approved');
  if (cachedFixture) {
    await field(sisyphus,'operation').selectOption('inference');
    await field(sisyphus,'inference-plan').fill(JSON.stringify({version:1,fixture:'sequence',variants:[{}]}));
    await click(sisyphus,'run');
    await laptop.waitForFunction(() => document.querySelector('#testing-banner').textContent.includes('Cached Chat inference running'));
  }
  await laptop.clock.setSystemTime(Date.now() + 600_001);
  if (!cachedFixture) await click(sisyphus,'run');
  await status(laptop,'Testing grant expired');
  await status(sisyphus,'Disconnected');
});
