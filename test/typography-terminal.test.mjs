import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readingFontFiles } from '../shell-files.mjs';
test('a mono change refits the open terminal and keeps the session',
  {timeout: 20_000}, async () => {
const portable=await build({ stdin:{
 contents:`
 import {createTerminalScreen} from './public/terminal-screen.js';
 import './public/components/reading-font-settings.ts';
 const host=document.getElementById('screen');
 const sizes=[],received=[];
 const screen=createTerminalScreen(host);
 window.fixture={sizes,received,screen};
 screen.connect({resize:(x,y)=>sizes.push([x,y]),write:v=>received.push(v)});
 screen.output('ALREADY-OPEN workspace 000O 11Il\\r\\n$ ');
 `, resolveDir:process.cwd()},bundle:true,format:'esm',platform:'browser',
 write:false });
const xterm=await readFile('vendor/xterm/xterm.css','utf8');
const contents=new Map(readingFontFiles);
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname.replace(/^\//,'');
 if(path==='entry.mjs'){
  res.setHeader('Content-Type','text/javascript');
  res.end(portable.outputFiles[0].contents);return;
 }
 if(!path){
  res.setHeader('Content-Type','text/html');
  res.end(`<!doctype html><meta name="viewport" content="width=device-width">
   <style>${xterm}</style><style>
   :root{--mono:ui-monospace,monospace;--reading:system-ui,sans-serif}
   pre,code,kbd,time {font-family:var(--mono)}
   #screen{width:760px;max-width:100%;height:485px}
   #screen .xterm{height:100%;overflow:hidden}
   </style><main><webllm-reading-font></webllm-reading-font>
   <code id="mono-value">0 O 1 I l keyboard</code>
   <div id="screen"></div></main><script type="module" src="entry.mjs"></script>`);
  return;
 }
 if(contents.has(path)){
  const [source,type]=contents.get(path);res.setHeader('Content-Type',type);
  res.end(await readFile(source));return;
 }
 res.statusCode=404;res.end();
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const {port}=server.address();
const browser=await chromium.launch({
 executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
 args:['--no-sandbox']
});
try{
 const page=await browser.newPage({viewport:{width:1100,height:900}});
 page.setDefaultTimeout(5000);
 await page.goto('http://127.0.0.1:'+port);
 await page.waitForFunction(()=>document.querySelector('.xterm-rows')
  ?.textContent.includes('ALREADY-OPEN workspace'));
 const get=async()=>{
  return page.evaluate(()=>({
   family:getComputedStyle(document.querySelector('.xterm-rows')).fontFamily,
   uiFamily:getComputedStyle(document.getElementById('mono-value')).fontFamily,
   dims:window.fixture.sizes.at(-1),n:window.fixture.sizes.length,
   transcript:document.querySelector('.xterm-rows').textContent.trim(),
   mounted:document.querySelectorAll('.xterm').length,
   viewport:document.documentElement.scrollWidth,
  }));
 };
 const before=await get();console.log('before',JSON.stringify(before));
 const mono = page.getByRole('combobox',{name:'Code / Terminal'});
 for(const label of ['IBM Plex Mono','JetBrains Mono']){
  await mono.click();
  await page.getByRole('option',{name:label,exact:false}).click();
  await page.waitForFunction(t=>getComputedStyle(document.querySelector('.xterm-rows'))
   .fontFamily.includes(t),label);
  const current=await get();console.log(label,JSON.stringify(current));
  const faces=await page.evaluate(label=>[...document.fonts]
    .filter(f=>f.family.replaceAll('"','')===label)
    .map(f=>[f.weight,f.status]),label);
  assert.deepEqual(faces,[['400','loaded'],['700','loaded']]);
  if(label==='IBM Plex Mono'){
   await page.locator('#screen').evaluate(host=>{
    const [cols,rows]=window.fixture.sizes.at(-1);
    const r=host.querySelector('.xterm-screen').getBoundingClientRect();
    host.style.width=Math.round(r.width/cols*95.5+14)+'px';
    host.style.height=Math.ceil(r.height/rows*30)+'px';
   });
   await page.waitForFunction(()=>{
    const [c,r]=window.fixture.sizes.at(-1);
    return c===95&&r===30;
   });
   assert.deepEqual((await get()).dims,[95,30]);
   console.log('Plex exact 95x30');
  }
  assert.equal(current.mounted,1);
  assert.match(current.transcript,/ALREADY-OPEN workspace/);
  assert.ok(current.uiFamily.includes(label));
 }
 await page.setViewportSize({width:390,height:844});
 await page.waitForFunction(c=>window.fixture.sizes.at(-1)[0]<c,before.dims[0]);
 const phone=await get();console.log('phone',JSON.stringify(phone));
 if (process.env.CAPTURE_DIR) await page.screenshot({
  path: process.env.CAPTURE_DIR + '/typography-terminal-390.png',
 });
 assert.equal(phone.viewport,390);
} finally { await browser.close(); await new Promise(r=>server.close(r)); }
});
