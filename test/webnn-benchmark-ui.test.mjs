import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {
  openSettings, closeSettings, selectRuntime, runtimeValues,
} from './helpers/settings.mjs';

test('FP16 and INT4 diagnostics close network after preflight with a caught positive control', {timeout:85000}, async t=>{
 const layout=JSON.parse(await readFile('onnx-export/k2-horizon-0.9b-int4/layout.json','utf8'));
 const {version}=JSON.parse(await readFile('public/k2-packed-manifest.json','utf8'));
 const common=['tokenizer.json','tokenizer_config.json','model.model.embed_tokens.weight','model.model.norm.weight',
   ...Array.from({length:28},(_,layer)=>['input_layernorm.weight','post_attention_layernorm.weight'].map(name=>'model.model.layers.'+layer+'.'+name)).flat()];
 const files=['model.onnx',...common,...Object.keys(layout.weights)].map(path=>({path,bytes:2}));
 const q4=Object.entries(layout.weights).map(([path,[rows,cols,hash]])=>({path:path+'.q4',bytes:rows*cols*18/32,hash}));
 const bundle=await build({stdin:{
   resolveDir:process.cwd(),
   contents:"import './public/components/ui.ts'; import './public/app.js';",
 },bundle:true,write:false,format:'esm',
   define:{__ONNX_FILES__:JSON.stringify(files),__INT4_PACK_WORKER_URL__:'"blank"'},
   plugins:[{name:'fake-backend',setup(b){
     b.onResolve({filter:/^onnxruntime-web\/all$/},()=>({path:'ort',namespace:'stub'}));
     b.onResolve({filter:/^@huggingface\/tokenizers$/},()=>({path:'tok',namespace:'stub'}));
     b.onLoad({filter:/^tok$/,namespace:'stub'},()=>({contents:"export class Tokenizer {encode(){return {ids:Array(fixture.length).fill(101)}} decode(){return '</ifm|think_faster> fixture answer'}}"}));
     b.onLoad({filter:/^ort$/,namespace:'stub'},()=>({contents:`
       export const env={wasm:{}};
       export class Tensor {constructor(type,data){this.data=data;this.location='cpu'} dispose(){} static fromMLTensor(t,opts){return {mlTensor:t,location:'ml-tensor',dispose:opts.dispose};}}
       export const InferenceSession={async create(graph, options){
         if(window.fixture.handoff) throw Error('Runtime setup after handoff');
         if ((!env.wasm.wasmBinary && !(window.fixture.ordinary && env.wasm.wasmPaths?.wasm?.endsWith('.jsep.wasm'))) || !options.externalData.length || !graph.length) throw Error('Missing staged inputs');
         const cpu=window.fixture.cpu;
         const config=JSON.stringify(options.executionProviders);
         if(cpu && (config!=='["wasm"]' ||
             options.graphOptimizationLevel!=='disabled'))
           throw Error('Expected only matching Wasm provider options');
         if(!cpu && options.executionProviders[0].name!=='webnn')
           throw Error('Expected WebNN provider');
         if(cpu) env.wasm.numThreads=2;
         if(cpu && window.fixture.ordinary) await window.closeDoor();
         const isLayer=Boolean(options.freeDimensionOverrides);
         const sample=new Float16Array([1,2,3,4]);
         if(isLayer && options.freeDimensionOverrides.capacity!==1024) throw Error('Unexpected diagnostic capacity');
         return {outputNames:['logits'],release:async()=>{window.fixture.releases++;},async run(){
           const fixture=window.fixture;
           fixture.steps++;
           if(fixture.oom)
             throw Error('failed to call OrtRun(). ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc');
           if(fixture.bad&&fixture.steps===2) await fetch('./negative-control');
           if(fixture.stopInt4 && fixture.steps===29)
             await new Promise(resolve=>{fixture.resume=resolve;});
           else if(fixture.pause && !fixture.stopInt4)
             await new Promise(resolve=>setTimeout(resolve,fixture.slow?500:50));
           if(fixture.timed){
             fixture.now+=2;
             await Promise.resolve();
             fixture.now+=3;
           }
           if(!cpu) options.executionProviders[0].context.dispatch({devices:['cpu']},{},{});
           if(isLayer){
             const ml=()=>{
               fixture.liveOutputs++;
               let disposed=false;
               return {location:'ml-tensor',mlTensor:{},dispose(){
                 if(disposed) fixture.doubleDisposals++;
                 else fixture.liveOutputs--;
                 disposed=true;
               }};
             };
             return {present_key:ml(),present_value:ml(),output:ml()};
           }
           let output=sample;
           if(fixture.ordinary){
             fixture.heads++;
             output=new Float16Array(fixture.heads===1?[0,0,1]:[0,1,0]);
           }
           if(fixture.int4) return {logits:new Tensor('float16',output)};
           const next={logits:new Tensor('float16',output)};
           for(let l=0;l<28;l++) for(const f of ['key','value']) next['present.'+l+'.'+f]=new Tensor('float16',sample);
           return next;
         }};
       }};`}));
   }}]});
 const shell=(await readFile('public/index.html','utf8'))
   .replace('<head>','<head><meta name="onnx-runtime-version" content="fixture">')
   .replace('<!-- app-scripts -->','<script type="module" src="./probe.js"></script>');
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 t.after(()=>browser.close());
 for(const variant of ['pass','missing','positive','stop','unsupported','int4-packed','int4-limited','int4-legacy','int4-serial-packed','int4-serial-legacy','int4-stop','int4-incomplete','int4-positive','ordinary-packed','ordinary-legacy','ordinary-incomplete','ordinary-prepare','cpu-pass','cpu-positive',
   'cpu-chat','cpu-missing','cpu-block-int4','cpu-oom','cpu-stop','kv','kv-stop']){
   const page=await browser.newPage({serviceWorkers:'block',viewport:{width:390,height:844}});
   const cpu=variant.startsWith('cpu-')&&variant!=='cpu-block-int4';
   const ordinary=variant.startsWith('ordinary')||variant==='cpu-chat';
   const int4=variant.startsWith('int4')||variant.startsWith('ordinary');
   page.setDefaultTimeout(10000);
   await page.addInitScript(({variant,cpu,int4,ordinary})=>{
     window.fixture={steps:0,bad:variant.endsWith('positive'),pause:variant.endsWith('stop'),
       slow:variant==='kv-stop',stopInt4:variant==='int4-stop',timed:['pass','int4-packed','int4-limited','int4-legacy','int4-serial-packed','int4-serial-legacy'].includes(variant),
       handoff:false,int4,ordinary,cpu,heads:0,contexts:0,releases:0,oom:variant==='cpu-oom',
       now:0,liveOutputs:0,doubleDisposals:0,tensorsDestroyed:0,contextsDestroyed:0};
     fixture.length = variant === 'ordinary-packed' ? 37 : 3;
     fixture.limit = variant === 'int4-limited';
     if(fixture.timed) performance.now=()=>fixture.now;
     Object.defineProperty(navigator,'ml',{value:cpu?undefined:{createContext:async()=>{
       fixture.contexts++;
       return {dispatch(){},createTensor:async({shape})=>{
         if (fixture.limit && shape.length === 2)
           throw Error('Only one-dimensional masks are available');
         return {destroy(){fixture.tensorsDestroyed++;}};
       },
         writeTensor(){},destroy(){fixture.contextsDestroyed++;}};
     }}});
     document.addEventListener('webllm:diagnostic-handoff',()=>window.fixture.handoff=true,{once:true});
   },{variant,cpu,int4,ordinary});
   let closed=false;
   const after=[];
   const before=[];
   await page.exposeBinding('closeDoor',()=>{closed=true});
   await page.addInitScript(()=>document.addEventListener('webllm:diagnostic-handoff',()=>void window.closeDoor(),{once:true}));
   await page.route('**/*',async route=>{
     const path=new URL(route.request().url()).pathname;
     if(route.request().url()==='https://provider.fixture.test/available'){return route.fulfill({body:'available',headers:{'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'}});}
     if(closed){after.push(path);return route.abort();}
     before.push(path);
     if(path==='/wllama/') return route.fulfill({contentType:'text/html',body:shell});
     if(path.endsWith('/probe.js')) return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
     if(path.endsWith('.jsep.wasm')) return route.fulfill({contentType:'application/wasm',body:Buffer.from([0,1])});
     return route.abort();
   });
   const mode = int4 && !variant.includes('serial') && !['ordinary-legacy','int4-stop'].includes(variant) ? '?prefill=32' : '';
   await page.goto('https://webnn.fixture.test/wllama/' + mode);
   if(!variant.endsWith('missing')) await page.evaluate(async ({variant,int4,version,files,common,q4})=>{
     const cache=await caches.open('k2-onnx-export-v1');
     const put=(id,path,bytes,value)=>cache.put('./.onnx-cache/'+encodeURIComponent(id)+'/'+bytes+'/'+path,new Response(value));
     if (!int4) for(const {path,bytes} of files) await put('public',path,bytes,'{}');
     else {
       for(const {path,bytes,hash} of q4) await put('public/q4-32/'+hash,path,bytes,'{}');
       for(const [i,path] of common.entries()) {
         const id=(variant.endsWith('legacy')||(variant.endsWith('incomplete')&&i%2))?'public':'public/'+version;
         const value=path.endsWith('embed_tokens.weight')?new Uint8Array(1128*1536*2):'{}';
         await put(id,path,2,value);
       }
     }
   },{variant,int4,version,files,common,q4});
   await openSettings(page);
   await selectRuntime(page, {backend: cpu?'onnx-cpu':'webnn'});
   if(variant==='unsupported') await selectRuntime(page, {backend: 'cpu'});
   else await selectRuntime(page, {model: int4?'k2-onnx-int4':'k2-onnx'});
   if(variant==='cpu-block-int4') {
     await selectRuntime(page, {model: 'k2-onnx-int4'});
     await selectRuntime(page, {backend: 'onnx-cpu'});
    assert.equal((await runtimeValues(page)).backend,'onnx-cpu');
    assert.equal((await runtimeValues(page)).model,'k2-onnx');
     assert.match(await page.locator('#onnx-model').innerText(),
       /ONNX CPU/);
     assert.deepEqual(await page.evaluate(()=>[fixture.steps,fixture.contexts]),[0,0]);
     assert.ok(!before.some(path=>path.endsWith('.wasm')));
     await page.close();
     continue;
   }
   if(ordinary){
     closed=!cpu;
     assert.equal(await page.evaluate(()=>navigator.onLine),true);
     assert.equal(await page.evaluate(()=>fetch('https://provider.fixture.test/available').then(r=>r.text())),'available');
     if(variant==='ordinary-prepare'){
       await page.locator('#prepare-model').click();
       await page.waitForFunction(()=>document.querySelector('#prepare-status').textContent.includes('cached on this device'));
       assert.deepEqual(await page.evaluate(()=>[fixture.steps,fixture.contexts]),[0,0]);
     } else {
       await closeSettings(page);
       await page.locator('#prompt').fill('Synthetic test prompt');
       await page.locator('#chat-form button[type=submit]').click();
       if(variant==='ordinary-incomplete'){
         await page.locator('#chat-prepare-model').waitFor();
         assert.equal(await page.locator('#status').textContent(),
           'INT4 is not saved for this selection. Prepare the model first.');
         assert.equal(await page.locator('#prompt').inputValue(),'Synthetic test prompt');
         assert.equal(await page.locator('#conversation .message--user').count(),0);
         assert.deepEqual(await page.evaluate(()=>[fixture.steps,fixture.contexts]),[0,0]);
       } else {
         await page.waitForFunction(()=>!document.querySelector('#chat-form button[type=submit]').disabled);
         assert.match(await page.locator('#conversation').textContent(),/fixture answer/, await page.locator('#status').textContent());
         assert.equal(await page.locator('#conversation .message--user').count(),1);
         assert.equal(await page.locator('#prompt').inputValue(),'');
         assert.equal(await page.evaluate(()=>fixture.heads),2);
         if (int4) {
           const chunks = variant === 'ordinary-packed' ? 2 : 3;
           const runs = (chunks + 1) * 28 + 2;
           assert.equal(await page.evaluate(() => fixture.steps), runs);
         }
         if(cpu) assert.equal(await page.evaluate(()=>fixture.contexts),0);
       }
     }
     assert.deepEqual(after,[]);
     assert.ok(!before.some(path=>path.includes('/onnx-int4/')));
     await page.close();
     continue;
   }
   await page.locator('#model-settings > summary').click();
   await page.getByText('Device diagnostics',{exact:true}).click();
   const status=page.locator('#webnn-benchmark-status');
   if (variant === 'kv' || variant === 'kv-stop') {
     await page.evaluate(async () => {
       const version = document.querySelector(
         'meta[name="onnx-runtime-version"]').content;
       const cache = await caches.open('k2-horizon-runtimes:/wllama/');
       await cache.put('./runtime/ort-wasm-simd-threaded.jsep.wasm?version=' +
         version, new Response('fixed'));
     });
     await page.locator('#webnn-test').selectOption('resident');
     assert.deepEqual(await page.evaluate(() =>
       [fixture.contexts,fixture.steps]), [0,0]);
     await page.locator('#run-webnn-benchmark').click();
     if (variant === 'kv-stop') {
       await page.waitForFunction(()=>fixture.steps>=1);
       await page.locator('#stop-webnn-benchmark').click();
       await page.waitForFunction(()=>
         document.querySelector('#webnn-benchmark-status').textContent.includes('Stopped'),
         null, {timeout:10000});
       await page.locator('#webnn-benchmark-export').waitFor();
       const stoppedDownload = page.waitForEvent('download');
       await page.locator('#save-webnn-benchmark').click();
       const stopped = JSON.parse(
         await readFile(await (await stoppedDownload).path(),'utf8'));
       assert.equal(stopped.outcome,'stopped');
       assert.equal(stopped.errorCode,'cancelled');
       assert.match(stopped.lastStartedStage,/^(host|resident):(init|prefill|decode|finishing)$/);
       assert.ok(Array.isArray(stopped.completedArms));
       assert.equal(stopped.error,undefined);
       assert.ok(stopped.preflight.stages.length>=4);
       // Reload: the sanitized partial report is recovered and exportable.
       closed=false;
       await page.reload();
       await page.waitForFunction(()=>
         document.querySelector('#webnn-benchmark-status').textContent.includes('Recovered an earlier diagnostic'));
       await openSettings(page);
       await page.locator('#model-settings > summary').click();
       await page.getByText('Device diagnostics',{exact:true}).click();
       const recoveredDownload = page.waitForEvent('download');
       await page.locator('#save-webnn-benchmark').click();
       const recovered = JSON.parse(
         await readFile(await (await recoveredDownload).path(),'utf8'));
       assert.equal(recovered.outcome,'stopped');
       assert.equal(recovered.lastStartedStage,stopped.lastStartedStage);
       assert.deepEqual(after,[]);
       await page.close();
       continue;
     }
     await page.locator('#webnn-benchmark-export').waitFor();
     const download = page.waitForEvent('download');
     await page.locator('#save-webnn-benchmark').click();
     const r = JSON.parse(await readFile(await (await download).path(),'utf8'));
     assert.deepEqual(r.order,['resident','host']);
     assert.equal(r.decision,'unsupported output binding');
     assert.deepEqual(r.resident.unsupported.dispatch.devices,['cpu']);
     assert.equal(r.resident.unsupported.kvLocations.cpu,56);
     assert.deepEqual(after,[]);
     await page.close();
     continue;
   }
   await page.locator('#run-webnn-benchmark').click();
   if(variant==='int4-stop'){
     await page.waitForFunction(()=>typeof fixture.resume==='function');
     assert.match(await status.textContent(),/Processing prompt · 1 \/ 32/);
     await page.locator('#stop-webnn-benchmark').click();
     await page.evaluate(()=>fixture.resume());
   } else if(variant.endsWith('stop')){
     await page.waitForFunction(()=>fixture.steps>=1);
     await page.locator('#stop-webnn-benchmark').click();
   }
   const match={pass:'Benchmark complete',missing:'Prepare model',positive:'did not complete',stop:'Benchmark stopped',unsupported:'Choose K2 Horizon','int4-packed':'Benchmark complete','int4-limited':'Benchmark complete','int4-legacy':'Benchmark complete','int4-serial-packed':'Benchmark complete','int4-serial-legacy':'Benchmark complete','int4-incomplete':'Prepare model','int4-positive':'did not complete','cpu-pass':'Benchmark complete',
   'cpu-positive':'did not complete','cpu-missing':'Prepare model',
   'cpu-oom':'ran out of runtime memory','cpu-stop':'Benchmark stopped','int4-stop':'Benchmark stopped'}[variant];
   await page.waitForFunction(text=>document.querySelector('#webnn-benchmark-status').textContent.includes(text),match);
   if(['pass','positive','stop','int4-packed','int4-limited','int4-legacy','int4-serial-packed','int4-serial-legacy','int4-stop','int4-positive','cpu-pass','cpu-positive','cpu-oom','cpu-stop'].includes(variant)){
     const event=page.waitForEvent('download');
     await page.locator('#save-webnn-benchmark').click();
     const report=JSON.parse(await readFile(await (await event).path(),'utf8'));
     assert.equal(report.preset,int4?'k2-onnx-int4':'k2-onnx');
     if(variant==='int4-stop'){
       assert.equal(report.reportOutcome,'stopped');
       assert.ok(report.runs.some(r=>r.stage==='Prefill failed'));
       assert.ok(!report.runs.some(r=>r.stage==='Prefill'||r.stage==='Decode'));
       assert.deepEqual(await page.evaluate(()=>{
         const {steps,releases,liveOutputs,doubleDisposals,tensorsDestroyed,contextsDestroyed}=fixture;
         return {steps,releases,liveOutputs,doubleDisposals,tensorsDestroyed,contextsDestroyed};
       }),{steps:29,releases:29,liveOutputs:0,doubleDisposals:0,tensorsDestroyed:4,contextsDestroyed:1});
       assert.ok(await page.locator('#run-webnn-benchmark').isEnabled());
       assert.ok(await page.locator('#stop-webnn-benchmark').isHidden());
     }
     if(int4 && !['int4-positive','int4-stop'].includes(variant)){
       const prompt = report.runs.find(r => r.stage === 'Prefill');
       assert.equal(prompt.capacity, 1024);
       const batches = variant === 'int4-limited' || variant.includes('serial') ? 32 : 1;
       assert.equal(prompt.calls, batches * 28 + 1);
       assert.equal(prompt.sessionRuns, batches * 28 + 1);
       assert.equal(prompt.layerRuns, batches * 28);
       assert.equal(prompt.headRuns, 1);
       assert.equal(prompt.promptBatchSize, 32 / batches);
       if (variant === 'int4-limited') {
         assert.equal(await page.evaluate(() => fixture.releases), 57);
       }
       assert.equal(prompt.layersMs,batches*28*5);
       assert.equal(prompt.headMs,5);
       const {prefill,decode}=report.instrumentation.phases;
       // Only the first layer of each row or batch submits synchronously.
       const totalMs = (batches * 28 + 1) * 5;
       assert.deepEqual(prefill,{count:batches,totalMs,submitMs:batches*2,waitMs:totalMs-batches*2});
       assert.deepEqual(decode,{count:8,totalMs:8*29*5,submitMs:8*2,waitMs:8*(29*5-2)});
       const rows=report.runs.filter(r=>r.stage==='Decode');
       assert.equal(rows.length,8);
       assert.deepEqual(rows.map(r=>r.pastTokens),[32,33,34,35,36,37,38,39]);
       assert.ok(rows.every(r=>r.headRuns===1 && r.sessionRuns===29 && r.layersMs===28*5 && r.headMs===5));
       assert.ok(rows.every(r=>r.layerRuns===28&&r.calls===29&&r.devices.length===1&&r.devices[0]==='cpu'));
       assert.equal(report.runs.find(r=>r.stage==='INT4 compiling and preparing KV').capacity,1024);
       if (variant==='int4-packed') {
         closed=false;
         await page.evaluate(()=>{fixture.handoff=false;document.addEventListener('webllm:diagnostic-handoff',()=>{fixture.handoff=true;void window.closeDoor()},{once:true})});
         await page.locator('#run-webnn-benchmark').click();
         await page.waitForFunction(()=>document.querySelector('#webnn-benchmark-status').textContent.startsWith('Benchmark complete'));
         const warmEvent=page.waitForEvent('download');
         await page.locator('#save-webnn-benchmark').click();
         const warmReport=JSON.parse(await readFile(await (await warmEvent).path(),'utf8'));
         assert.equal(warmReport.runnerCache,'reused');
         assert.equal(warmReport.runs.find(r=>r.stage==='INT4 preparing KV').capacity,1024);
       }

     }
     assert.equal(report.requestedDevice,cpu?'cpu':'npu');
     assert.equal(report.executionProvider,cpu?'wasm':'webnn');
     if(cpu) assert.equal(await page.evaluate(()=>fixture.contexts),0);
     if(variant==='cpu-stop'){
       assert.equal(report.reportOutcome,'stopped');
       assert.equal(await page.evaluate(()=>fixture.releases),1);
     }
     if(variant==='cpu-oom'){
       assert.equal(await page.evaluate(()=>fixture.releases),1);
       assert.equal(report.reportOutcome,'failed');
       assert.equal(report.observedDevice,undefined);
       const aborted=report.runs.find(r=>r.stage==='Prefill failed');
       assert.equal(aborted.failure,'allocation');
       assert.equal(aborted.ortErrorCode,6);
     }
     if(variant==='cpu-pass'){
       assert.equal(report.wasmConfiguredThreads,2);
       assert.equal(report.observedDevice,'cpu');
       assert.equal(report.placementBasis,'wasm-only-session');
       assert.deepEqual(report.runs.filter(r=>r.stage==='Decode')
         .map(r=>r.pastTokens),[32,33,34,35,36,37,38,39]);
     }
     if(variant==='pass'){
       assert.equal(report.runnerCache,'initialized');
       assert.equal(report.runs.filter(x=>x.stage==='Decode').length,8);
       assert.ok(report.runs.some(x=>x.devices?.includes('cpu')));
       assert.ok(report.runs.some(x=>x.callsWithDevices===1));
       const prompt=report.runs.find(r=>r.stage==='Prefill');
       assert.equal(prompt.promptTokens,32);
       assert.equal(prompt.sessionRuns,1);
       assert.equal(prompt.layerRuns,undefined);
       assert.deepEqual([prompt.sessionMs,prompt.submitMs,prompt.waitMs],[5,2,3]);
       const rows=report.runs.filter(r=>r.stage==='Decode');
       assert.ok(rows.every(r=>r.sessionRuns===1 && r.sessionMs===5 && r.submitMs===2 && r.waitMs===3));
       assert.deepEqual(report.instrumentation.phases.prefill,{count:1,totalMs:5,submitMs:2,waitMs:3});
       assert.deepEqual(report.instrumentation.phases.decode,{count:8,totalMs:40,submitMs:16,waitMs:24});
       assert.ok(report.runs.every(run=>!run.text&&!run.reasoning));
       closed=false;
       await page.evaluate(()=>{fixture.handoff=false;document.addEventListener('webllm:diagnostic-handoff',()=>{fixture.handoff=true;void window.closeDoor()},{once:true})});
       await page.locator('#run-webnn-benchmark').click();
       await page.waitForFunction(()=>document.querySelector('#webnn-benchmark-status').textContent.startsWith('Benchmark complete'));
       const warmEvent=page.waitForEvent('download');
       await page.locator('#save-webnn-benchmark').click();
       const warmReport=JSON.parse(await readFile(await (await warmEvent).path(),'utf8'));
       assert.equal(warmReport.runnerCache,'reused');
       assert.equal(warmReport.runs.filter(r=>r.stage==='FP16 session initialization').length,0);

     }
   }
   if(variant.endsWith('positive')) assert.deepEqual(after,['/wllama/negative-control']);
   else assert.deepEqual(after,[]);
   assert.equal(before.filter(p=>p.endsWith('.jsep.wasm')).length, ['pass','positive','stop','int4-packed','int4-limited','int4-legacy','int4-serial-packed','int4-serial-legacy','int4-stop','int4-positive','cpu-pass','cpu-positive','cpu-oom','cpu-stop'].includes(variant)?1:0);
   if(['missing','unsupported','int4-incomplete','cpu-missing'].includes(variant)) assert.ok(await page.locator('#webnn-benchmark-export').isHidden());
   assert.ok(!before.some(path=>path.includes('/onnx-int4/manifest') || path.includes('/onnx-int4/k2-')));
   await page.close();
 }
});
