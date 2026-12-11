import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer,request} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {chromium} from 'playwright-core';

const entrypoints=['index.bundled.html','sw.bundled.js'];
const readEntries=dir=>Promise.all(entrypoints.map(file=>readFile(join(dir,file),'utf8')));
const release=html=>html.match(/offline-release" content="([a-f0-9]{64})"/)[1];

test('a previously installed app takes the new release without closing an active tab or deleting user data',{timeout:120000},async t=>{
  const curr=await readEntries('public');
  const oldDir=process.env.WEBLLM_PREVIOUS_RELEASE_DIR;
  const old=oldDir?await readEntries(oldDir):curr.map(s=>s.replaceAll(release(curr[0]),'8'.repeat(64)).replace('if (compatible) await self.skipWaiting();',''));
  assert.notEqual(release(old[0]),release(curr[0]));
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0'},stdio:['ignore','pipe','inherit']});
  t.after(()=>server.kill());
  const [address]=await once(server.stdout,'data');
  const upstream='http://'+String(address).match(/127\.0\.0\.1:\d+/)[0];
  let served=old;
  const proxy=createServer((incoming,response)=>{
    const path=new URL(incoming.url,upstream).pathname;
    const filename=path==='/wllama/'?0:path==='/wllama/sw.js'?1:-1;
    if(filename>=0) {
      const content=served[filename];
      response.writeHead(200,{'Content-Type':filename===0?'text/html; charset=utf-8':'text/javascript; charset=utf-8','Content-Length':Buffer.byteLength(content),'Cache-Control':'no-cache','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}).end(content);
      return;
    }
    const transfer=request(upstream+incoming.url,{method:incoming.method},r=>{response.writeHead(r.statusCode,r.headers);r.pipe(response)});
    transfer.on('error',()=>response.destroy()); response.on('close',()=>transfer.destroy()); transfer.end();
  }).listen(0,'127.0.0.1');
  t.after(()=>proxy.close()); await once(proxy,'listening');
  const origin='http://127.0.0.1:'+proxy.address().port;
  const userData=await mkdtemp(join(tmpdir(),'webllm-pwa-profile.'));
  const context=await chromium.launchPersistentContext(userData,{executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,chromiumSandbox:true,args:['--disable-background-networking','--no-proxy-server']});
  t.after(async()=>{await context.close();await rm(userData,{recursive:true,force:true})});
  const page=context.pages()[0];
  await page.goto(origin+'/wllama/');
  await page.waitForFunction(()=>/^(Ready for offline use|App saved for offline use)/.test(document.querySelector('#offline-status')?.textContent??''),null,{timeout:35000});
  assert.equal(await page.locator('meta[name="offline-release"]').getAttribute('content'),release(old[0]));
  const stored=await page.evaluate(async()=>{
    localStorage.setItem('pwa-update-proof','conversation saved');
    const model=await caches.open('k2-horizon-onnx-v1:/wllama/');
    await model.put(new URL('./onnx/marker.weight',document.baseURI),new Response('cached model weights'));
    const opfs=await navigator.storage.getDirectory();
    const file=await opfs.getFileHandle('draft-user-file',{create:true});
    const writer=await file.createWritable();await writer.write('unsent file bytes');await writer.close();
    return Array.from(await caches.keys());
  });
  assert.ok(stored.includes('k2-horizon-shell:/wllama/:'+release(old[0])));
  await page.locator('#prompt').fill('Unsubmitted draft');
  served=curr;
  const escape=await context.newPage();
  // Keep the rescue page passive so the old app remains open and determines
  // the update result independently below.
  await escape.route('**/assets/pwa-*.js', route=>route.abort());
  await escape.goto(origin+'/wllama/latest');
  assert.equal(await escape.locator('meta[name="offline-release"]').getAttribute('content'),release(curr[0]));
  await escape.close();
  await page.evaluate(async()=>{const registration=await navigator.serviceWorker.getRegistration();await registration.update();});
  // The already-open document must not be forcibly reloaded mid-task.
  assert.equal(await page.locator('meta[name="offline-release"]').getAttribute('content'),release(old[0]));
  assert.equal(await page.locator('#prompt').inputValue(),'Unsubmitted draft');
  const controlled=await page.evaluate(async()=>{
    const registration=await navigator.serviceWorker.getRegistration();
    const ask=()=>new Promise(resolve=>{
      const channel=new MessageChannel();
      channel.port1.onmessage=({data})=>{channel.port1.close();resolve(data)};
      navigator.serviceWorker.controller.postMessage('offline-release',[channel.port2]);
    });
    // A successful installation should claim the old document even while the
    // HTML stays unchanged. Read controller version instead of worker URL.
    for(let i=0;i<130;i++){
      const current=await ask();
      if(current!==document.querySelector('meta[name="offline-release"]').content)
        return {current,waiting:Boolean(registration.waiting)};
      await new Promise(r=>setTimeout(r,50));
    }
    return {current:await ask(),waiting:Boolean(registration.waiting)};
  });
  assert.deepEqual(controlled,{current:release(curr[0]),waiting:false},'new app must activate while the old window is still open');

  const newTab=await context.newPage(); await newTab.goto(origin+'/wllama/');
  assert.equal(await newTab.locator('meta[name="offline-release"]').getAttribute('content'),release(curr[0]));
  await newTab.waitForFunction(()=>document.querySelector('#offline-status')?.textContent.startsWith('App saved for offline use'));
  const contents=await newTab.evaluate(async()=>{
    const model=await caches.open('k2-horizon-onnx-v1:/wllama/');
    const file=await (await navigator.storage.getDirectory()).getFileHandle('draft-user-file');
    return [localStorage.getItem('pwa-update-proof'),await (await model.match(new URL('./onnx/marker.weight',document.baseURI))).text(),await (await file.getFile()).text(),await caches.keys()];
  });
  assert.deepEqual(contents.slice(0,3),['conversation saved','cached model weights','unsent file bytes']);
  assert.ok(contents[3].includes('k2-horizon-shell:/wllama/:'+release(old[0])));
  const latest=await context.request.get(origin+'/wllama/latest');
  assert.ok(latest.ok());
  assert.equal(latest.headers()['cache-control'],'no-store');
  assert.equal(release(await latest.text()),release(curr[0]));
  const prior=new Set((old[1].match(/assets\/[A-Za-z0-9._-]+-[A-Z0-9]{8}\.js/g) ?? []));
  const nextAssets=new Set((curr[1].match(/assets\/[A-Za-z0-9._-]+-[A-Z0-9]{8}\.js/g) ?? []));
  const oldOnly=[...prior].find(path=>!nextAssets.has(path));
  await context.setOffline(true);
  if (oldOnly) assert.equal(await page.evaluate(async path=>(await fetch(path,{cache:'no-store'})).status,oldOnly),200);
  await newTab.reload();
  assert.equal(await newTab.locator('meta[name="offline-release"]').getAttribute('content'),release(curr[0]));
  await newTab.waitForFunction(()=>document.querySelector('#offline-status')?.textContent.startsWith('App saved for offline use'));
  assert.equal(await newTab.evaluate(()=>crossOriginIsolated),true);

  // A second release lets the updated UI prove that reload is controlled by
  // the author, not silently forced on every open document.
  const thirdId='7'.repeat(64);
  served=curr.map(entry=>entry.replaceAll(release(curr[0]),thirdId));
  await newTab.locator('#prompt').fill('Keep this draft at reload');
  await newTab.evaluate(()=>{document.querySelector('#chat-form button[type=submit]').disabled=true});
  await context.setOffline(false);
  await newTab.getByRole('button',{name:'Reload to update'}).waitFor({timeout:15000});
  assert.equal(await newTab.locator('meta[name="offline-release"]').getAttribute('content'),release(curr[0]));
  await newTab.evaluate(()=>{document.querySelector('#chat-form button[type=submit]').disabled=true});
  await newTab.getByRole('button',{name:'Reload to update'}).click();
  await newTab.getByText(/Finish or stop this run|Stop or finish/).waitFor();
  assert.equal(await newTab.locator('#prompt').inputValue(),'Keep this draft at reload');
  await newTab.evaluate(()=>{document.querySelector('#chat-form button[type=submit]').disabled=false});
  await newTab.getByRole('button',{name:'Reload to update'}).click();
  await newTab.waitForFunction(id=>document.querySelector('meta[name="offline-release"]').content===id,thirdId);
  assert.equal(await newTab.locator('#prompt').inputValue(),'Keep this draft at reload');
});
