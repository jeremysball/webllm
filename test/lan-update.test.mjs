import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {lanKey,open,seal} from '../public/lan-wire.js';

const origin='http://127.0.0.1:18774';
const addr=process.env.LAN_TEST_ADDRESS;
const key=process.env.LAN_TEST_KEY;
const exec=promisify(execFile);
test('LAN-only link sends encrypted events and invokes the normal update UI',
  {skip:!addr || !key,timeout:90000}, async t=>{
  const app=spawn(process.execPath,['server.mjs'],{
    env:{...process.env,PORT:'18774',LAN_TEST_KEY:''},stdio:['ignore','pipe','inherit']});
  t.after(()=>app.kill());
  await once(app.stdout,'data');
  const cryptoKey=await lanKey(key);
  const post=(body,from=origin)=>fetch(addr+'/v1/link',{
    method:'POST',headers:{origin:from},body,redirect:'error'});
  const body=await seal(cryptoKey,'tabrun-request',{time:Date.now(),event:null});
  assert.equal((await post(body,'https://example.org')).status,403);
  assert.equal((await post(body.slice(0,-1)+(body.endsWith('a')?'b':'a'))).status,403);
  const ack=await post(body);
  assert.equal(ack.status,200);
  await open(cryptoKey,'tabrun-reply:'+body.slice(0,24),await ack.text());
  assert.equal((await post(body)).status,403);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH ||
    chromium.executablePath(),chromiumSandbox:true,env:{...process.env,LAN_TEST_KEY:''}});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const messages=[];
  page.on('request',r=>{if(r.url().startsWith(addr)) messages.push(r)});
  await page.goto(origin+'/wllama/');
  await page.waitForFunction(()=>/^(Ready for offline use|App saved for offline use)/
    .test(document.querySelector('#offline-status').textContent),null,{timeout:40000});
  const version=()=>page.locator('meta[name="offline-release"]').getAttribute('content');
  const old=await version();
  assert.equal(messages.length,0);
  await page.evaluate(({addr,key})=>{
    document.querySelector('#loop-lan').checked=true;
    document.querySelector('#loop-url').value=addr;
    document.querySelector('#loop-token').value=key;
    document.querySelector('#loop-connect').click();
  },{addr,key});
  await page.waitForFunction(()=>document.querySelector('#loop-status').textContent
    .includes('acknowledged'),null,{timeout:12000});
  await page.locator('#prompt').fill('private unsent draft');
  console.log('paired',old);
  await exec(process.execPath,['build.mjs'],{env:{...process.env,LAN_TEST_KEY:''}});
  const next=await (await fetch(origin+'/wllama/')).text();
  const id=next.match(/offline-release" content="([a-f0-9]{64})"/)[1];
  assert.notEqual(id,old);
  console.log('ANNOUNCE',id);
  await page.waitForFunction(()=>!document.querySelector('#reload-app').hidden,
    null,{timeout:45000});
  assert.equal(await version(),old);
  await page.evaluate(()=>document.querySelector('#loop-stop').click());
  assert.ok(messages.length>=3);
  for(const req of messages){
    assert.equal(req.url(),addr+'/v1/link');
    assert.ok(!req.headers().authorization);
    assert.ok(/^[a-f0-9]+$/.test(req.postData()) && !req.postData().includes(key));
  }
  await Promise.all([page.waitForEvent('load'),page.locator('#reload-app').click()]);
  assert.equal(await version(),id);
  assert.equal(await page.locator('#prompt').inputValue(),'private unsent draft');
  console.log('loaded',id);
});
