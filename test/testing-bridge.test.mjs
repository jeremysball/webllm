import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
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
async function status(page, expected, name = 'state') {
  await page.waitForFunction(
    ([selector, text]) => document.querySelector(selector)?.textContent.includes(text), [sel(name), expected])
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

test('static PWA pairs by manual or QR handoff and runs only approved fixed tests', {skip:!chrome,timeout:50_000}, async t => {
  const exchanges = [];
  const server = createServer(async (req,res) => {
    exchanges.push(req.url);
    const path = new URL(req.url,'http://localhost').pathname;
    if (!path.startsWith('/wllama/') || path.includes('%')) return res.writeHead(404).end();
    const file = path === '/wllama/' ? 'index.html' : path.slice('/wllama/'.length);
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
  await click(laptop,'approve');
  await status(sisyphus,'Approved');
  await laptop.clock.setSystemTime(Date.now() + 600_001);
  await click(sisyphus,'run');
  await status(laptop,'Testing grant expired');
  await status(sisyphus,'Disconnected');
});
