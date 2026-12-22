import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {terminalDefines} from '../scripts/terminal-loader.mjs';
import release from '../fixtures/runtime-descriptor.json' with {type:'json'};
const buildTerminalApp=()=>build({entryPoints:['public/app.js'],bundle:true,write:false,format:'esm',
   define:{...terminalDefines(), __ONNX_FILES__:'[]',
     __OMP_CAPABILITIES__:'{"version":"omp-read-1","terminal":true}'},
   plugins:[{name:'unloaded-model-placeholder',setup(b){
     b.onResolve({filter:/^@wllama\/wllama$/},()=>({path:'idle',namespace:'model-fixture'}));
     b.onLoad({filter:/^idle$/,namespace:'model-fixture'},()=>({contents:`
       export class ModelManager { async getModels() { return []; } }
       export class Wllama {
         modelManager = new ModelManager();
         async loadModel() { throw new Error('Terminal boot must not load a model'); }
         createChatCompletion() { throw new Error('Shell commands must not invoke a model'); }
       }`}));
   }}]});
test('real xterm binds a guest PTY and reads a read-only selected snapshot', {timeout:200000}, async t=>{
 const app=await buildTerminalApp();
 const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0'}});
 t.after(()=>server.kill());
 const [addr]=await once(server.stdout,'data');
 const origin='http://'+String(addr).match(/127\.0\.0\.1:\d+/)[0];
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:1000,height:960}});
 await ctx.addInitScript(()=>{
   window.selectedProof='measure-'+crypto.randomUUID();
   window.showDirectoryPicker=async()=>{
     const root=await navigator.storage.getDirectory();
     const dir=await root.getDirectoryHandle('terminal-fixture',{create:true});
     const file=await dir.getFileHandle('terminal.txt',{create:true});
     const writer=await file.createWritable();await writer.write(window.selectedProof+'\n');await writer.close();return dir;
   };
 });
 await ctx.route('**/*',r=>r.request().url().startsWith(origin+'/')||r.request().url().startsWith('blob:'+origin)?r.continue():r.abort());
 const page=await ctx.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/assets/app-*.js',r=>r.fulfill({contentType:'text/javascript',body:app.outputFiles[0].text}));
 await page.goto(origin+'/wllama/');
 // Seed the previous unsplit install. Migrate without the runtime origin.
 await page.evaluate(async ({files, version}) => {
   const assets = await Promise.all(files.map(async ({name, sha256}) => {
     const file = await (await fetch(`omp-runtime/${name}`)).blob();
     const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
     if (new Uint8Array(hash).toHex() !== sha256) throw new Error(name);
     return [name, file];
   }));
   const request = indexedDB.open('webllm-terminal-packages', 1);
   request.onupgradeneeded = () => request.result.createObjectStore('packages');
   await new Promise((resolve, reject) => {
     request.onsuccess = resolve;
     request.onerror = () => reject(request.error);
   });
   const tx = request.result.transaction('packages', 'readwrite');
   const store = tx.objectStore('packages');
   for (const [name, blob] of assets) store.put(blob, [version, name]);
   store.put([version], 'installed');
   await new Promise((resolve, reject) => {
     tx.oncomplete = resolve;
     tx.onabort = () => reject(tx.error);
   });
   request.result.close();
 }, release);
 await page.route('**/omp-runtime/**', route => route.abort());
 await page.locator('#terminal-tab').click();
 await page.locator('#terminal-mode-linux').click();
 await page.locator('#terminal-project').click();
 await page.waitForFunction(()=>/Project open/.test(document.querySelector('#folder-status').textContent));
 const firstWorker = page.waitForEvent('worker', {
   predicate: worker => worker.url().startsWith('blob:'),
 });
 await page.locator('#terminal-start').click();
 const vm = await firstWorker;
 const compiled = await page.evaluateHandle(() => window.webllmV86Core);
 const stopped = once(vm, 'close');
 await page.locator('#terminal-stop').click();
 await stopped;
 await page.locator('#terminal-start').click();
 await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Linux is ready.'),null,{timeout:150000});
 await page.waitForFunction(()=>document.querySelector('#terminal-boot-log')?.textContent.includes('Linux version'),null,{timeout:35000});
 assert.ok(await page.evaluate(async core =>
   core instanceof WebAssembly.Module && core === await window.webllmV86Core,
 compiled), 'second VM reuses the compiled core after Stop');
 await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('guest:/tmp/omp-project'))
 await page.keyboard.type('cat terminal.txt; echo blocked > terminal.txt; /staging/omp --version');
 await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes(window.selectedProof),null,{timeout:35000});
 await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('omp/19.4.11'),null,{timeout:35000});
 const rendered=await page.locator('.xterm-rows').textContent(); console.log(rendered);
 assert.match(rendered,/Read-only file system/);
 assert.deepEqual(errors,[]);
 assert.equal(await page.evaluate(async()=>{const root=await navigator.storage.getDirectory();const dir=await root.getDirectoryHandle('terminal-fixture');const f=await dir.getFileHandle('terminal.txt');return (await (await f.getFile()).text())===window.selectedProof+'\n';}),true);
 await page.locator('#terminal-stop').click();
 await page.locator('#terminal-start:visible:enabled').waitFor();
});
