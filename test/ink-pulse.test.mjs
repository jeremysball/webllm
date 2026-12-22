import { models } from "../public/model-catalog.js";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { closeSettings, openSettings, selectRuntime } from './helpers/settings.mjs';
import { serveBrowserEntry } from './helpers/browser-entry.mjs';

test('measured transfer, receipt and cancellation respect reduced motion', {timeout:30000}, async t=>{
 const total=models.find(e=>e.id==="0.9B/1B-Q4_K_M").bytes;
 const origin=await serveBrowserEntry(t,{offline:false,
 plugins:[{name:'fixture-model',setup(b){
 b.onResolve({filter:/^@wllama\/wllama$/},()=>({path:'model',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
 const saved=[];
 window.clearFixtureCache=()=>{ saved.length=0; };
 export class ModelManager {
 async getModels(){return saved;}
 async downloadModel({url},{signal,progressCallback}){
  window.fixtureProgress=(loaded,total)=>progressCallback({loaded,total});
  return await new Promise((resolve,reject)=>{
   window.fixtureDone=()=>{
    const model={url,files:[],loraUrls:[],size:${total},validate:()=> 'valid'};
    saved.push(model);
    resolve(model);
   };
   signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  });
 }}
 export class Wllama {
 modelManager=new ModelManager();
 async loadModel(){throw new Error('should not load in preparation')}
 }`}));
 }}]});
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 t.after(()=>browser.close());
 const read=page=>page.evaluate(()=>{const rail=document.querySelector('#prepare-feedback .transfer-ink');return {
   value:document.querySelector('#prepare-progress').value,
   scale:new DOMMatrix(getComputedStyle(rail).transform).a,
   duration:getComputedStyle(rail).transitionDuration,
   receipt:document.querySelector('#prepare-status').dataset.receipt??null,
   text:document.querySelector('#prepare-status').textContent
 };});
 const log=[];
 for(const [width,motion,paper] of [[1280,'no-preference',false],[390,'reduce',true]]) {
  const page=await browser.newPage({serviceWorkers:'block',viewport:{width,height:width===390?844:900},reducedMotion:motion});
  const cap=async label=>{if(process.env.CAPTURE_DIR)await page.screenshot({path:process.env.CAPTURE_DIR+'/'+width+'-'+label+'.png',fullPage:true});};
  await page.goto(origin);
  if(paper) await page.getByRole('button',{name:'Paper theme'}).click();
  await openSettings(page);
  await cap('before');
  await selectRuntime(page,{model:'0.9B/1B-Q4_K_M',backend:'cpu'});
  await page.locator('#prepare-model').click();
  await page.waitForFunction(()=>!!window.fixtureProgress);
  assert.equal(await page.locator('#prepare-feedback #prepare-status[role=status]').count(),1);
  assert.equal(await page.locator('#stop-chat').isHidden(),true);
  assert.equal(await page.locator('#stop-preparing').evaluate(e=>e===document.activeElement),true);
  assert.equal(await page.locator("#stop-preparing").evaluate(e=>{const b=e.getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight;}),true);
  const before=await page.locator('#prepare-model').evaluate(e=>e.getBoundingClientRect().top);
  await page.evaluate(bytes=>window.fixtureProgress(bytes,0),Math.ceil(total*.12));
  await page.locator('#prepare-details > summary').click();
  await page.getByText('Download progress (may include resumed bytes)').waitFor();
  assert.ok(await page.locator('#prepare-progress').isHidden());
  await page.locator('#prepare-details > summary').click();
  await page.evaluate(([bytes,total])=>window.fixtureProgress(bytes,total),[Math.ceil(total*.24),total]);
  await page.waitForFunction(()=>document.querySelector('#prepare-progress').value===24);
  await page.evaluate(([bytes,total])=>window.fixtureProgress(bytes,total),[Math.ceil(total*.68),total]);
  await page.waitForFunction(()=>document.querySelector('#prepare-progress').value===68);
  const first=await read(page);
  assert.match(first.text,/Downloading and saving GGUF files/);
  assert.equal(first.duration,motion==='reduce'?'0s':'0.16s');
  await page.waitForFunction(()=>Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('#prepare-feedback .transfer-ink')).transform).a-.68)<.01);
  await cap('transfer');
  assert.equal(await page.locator('#prepare-model').evaluate(e=>e.getBoundingClientRect().top),before);
  const settled=await read(page);assert.ok(Math.abs(settled.scale-.68)<.01);
  await page.evaluate(()=>window.fixtureDone());
  await page.waitForFunction(()=>document.querySelector('#prepare-status').dataset.receipt==='done');
  assert.equal(await page.locator('#prepare-feedback .transfer-meter').isHidden(),true);
  const animation=await page.locator('#prepare-status').evaluate(e=>getComputedStyle(e,'::before').animationName);
  assert.equal(animation,motion==='reduce'?'none':'receipt-strike');
  await cap('complete');
  await page.evaluate(()=>window.clearFixtureCache());
  await page.locator('#prepare-model').click();
  await page.waitForFunction(()=>document.querySelector('#prepare-status').textContent.includes('Downloading'));
  await page.waitForFunction(()=>document.querySelector('#stop-preparing').checkVisibility());
  await page.locator('#stop-preparing').click();
  await page.waitForFunction(()=>document.querySelector('#prepare-status').textContent==='Stopped.');
  assert.equal((await read(page)).receipt,null);
  assert.equal(await page.locator('#prepare-feedback .transfer-meter').isHidden(),true);
  log.push({width,motion,first,settled,animation,cancelled:await read(page)});
  await closeSettings(page);
  await page.locator('#prompt').fill('Preserve this draft');
  await page.locator('#chat-form button[type=submit]').click();
  await page.locator('#chat-prepare-model').click();
  await page.locator('#stop-preparing').click();
  await page.locator('#retry-preparation').waitFor();
  await page.locator('#terminal-tab').click();
  await openSettings(page);
  await page.locator('#retry-preparation').click();
  await page.locator('#stop-preparing').waitFor();
  await closeSettings(page);
  assert.ok(await page.locator('#terminal-panel').isVisible());
  assert.ok(await page.locator('#prepare-feedback-home #stop-preparing').isVisible());
  await page.locator('#stop-preparing').click();
  await page.locator('#retry-preparation').waitFor();
  await page.close();
 }
 if(process.env.CAPTURE_DIR)await writeFile(process.env.CAPTURE_DIR+'/timeline.json',JSON.stringify(log,null,2));
});
