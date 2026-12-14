import assert from 'node:assert/strict';
import {promisify} from 'node:util';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {generatePairingToken,startCollector} from '../tools/benchmark-loop/server.mjs';

// Uses a private checkout. The agent builds a second real release in place.
test('paired update uses the guarded PWA reload', {timeout:100000}, async t=>{
  const app=spawn(process.execPath,['server.mjs'],{
    env:{...process.env,PORT:'0'},stdio:['ignore','pipe','inherit']});
  t.after(()=>app.kill());
  const [address]=await once(app.stdout,'data');
  const origin='http://'+String(address).match(/127\.0\.0\.1:\d+/)[0];
  const token=generatePairingToken();
  const {server,baseUrl}=await startCollector({enabled:true,port:0,token,
    allowedOrigins:[origin]});
  t.after(()=>server.close());
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH ||
    chromium.executablePath(),chromiumSandbox:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.on('pageerror',error=>console.error(error.name));
  const logs=async()=> (await (await fetch(baseUrl+'/debug',{
    headers:{authorization:'Bearer '+token}})).json());
  await page.goto(origin+'/wllama/');
  await page.waitForFunction(()=>/^(Ready for offline use|App saved for offline use)/
    .test(document.querySelector('#offline-status').textContent),null,{timeout:40000});
  const version=()=>page.locator('meta[name="offline-release"]').getAttribute('content');
  const old=await version();
  assert.deepEqual((await logs()).events,[]);
  const pair=async()=>{
    await page.evaluate(({baseUrl,token})=>{
      document.querySelector('#loop-url').value=baseUrl;
      document.querySelector('#loop-token').value=token;
      document.querySelector('#loop-connect').click();
    },{baseUrl,token});
    await page.waitForFunction(()=>document.querySelector('#loop-status').textContent
      .includes('acknowledged'),null,{timeout:8000});
  };
  await pair();
  await page.evaluate(()=>window.dispatchEvent(new ErrorEvent('error',{message:'private error'})));
  await page.locator('#prompt').fill('unsent private draft');
  const env={...process.env,PORT:new URL(origin).port,
    COLLECTOR_PORT:new URL(baseUrl).port,WEBLLM_BENCH_TOKEN:token};
  await promisify(execFile)(process.execPath,['tools/benchmark-loop/agent.mjs','push'],{env});
  const next=(await logs()).release;
  assert.notEqual(old,next);
  await page.waitForFunction(()=>!document.querySelector('#reload-app').hidden);
  assert.equal(await version(),old);
  await page.evaluate(()=>{
    document.querySelector('#chat-form button[type=submit]').disabled=true;
    document.querySelector('#reload-app').click();
  });
  assert.equal(await version(),old);
  assert.equal(await page.locator('#prompt').inputValue(),'unsent private draft');
  await page.evaluate(()=>{document.querySelector('#chat-form button[type=submit]').disabled=false;});
  await Promise.all([page.waitForEvent('load'),page.locator('#reload-app').click()]);
  assert.equal(await version(),next);
  assert.equal(await page.locator('#prompt').inputValue(),'unsent private draft');
  await pair();
  const {events}=await logs();
  for (const code of ['connected','page-error','update-check','update-ready']) {
    assert.ok(events.some(e=>e.release===old && e.code===code),code);
  }
  assert.ok(events.some(e=>e.release===next && e.code==='connected'));
  assert.ok(!JSON.stringify(events).includes('private'));
  console.log({old,next,codes:events.map(e=>e.code)});
});
