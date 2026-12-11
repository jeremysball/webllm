import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {build} from 'esbuild';

const projection='model.a.weight', q4=projection+'.q4', common='tokenizer.json';
const packed=Buffer.from('88888888888888888888888888888888003c','hex');
const raw=Buffer.alloc(64), shared=Buffer.from('{}');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const manifest={schema:1,version:'fixture',checkpoint:'test',files:[
 {path:q4,bytes:packed.length,sha256:sha(packed),kind:'projection'},
 {path:common,bytes:shared.length,sha256:sha(shared),kind:'common'}
],total:packed.length+shared.length};
const layout={weights:{[projection]:[1,32,sha(packed)]}};
const fixtures={'k2-packed-manifest.json':manifest,'layout.json':layout};

test('real browser validates clean packed fetch, corruption, and explicit absence fallback', {timeout:45000}, async t=>{
 const script=(await build({format:'esm',write:false,bundle:true,stdin:{resolveDir:process.cwd(),contents:`
   import {stageInt4} from './public/onnx-int4-source.js';
   window.run=async()=>{const status=[],events=[],legacy=[];
     try{
       const read=await stageInt4({id:'public',open:async path=>{
         legacy.push(path);return fetch('/legacy/'+path);
       }},[{path:'model.a.weight',bytes:64},{path:'tokenizer.json',bytes:2}],value=>status.push(value),e=>events.push(e),new AbortController().signal);
       return {ok:true,bytes:Array.from(new Uint8Array(await (await read('model.a.weight.q4')).arrayBuffer())),status,events,legacy};
     }catch(error){return {ok:false,error:error.message,status,events,legacy};}
   };
 `},plugins:[{name:'tiny-verified-checkpoint',setup(b){b.onResolve({filter:/(layout|k2-packed-manifest)\.json$/},a=>({path:a.path.split('/').at(-1),namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:JSON.stringify(fixtures[a.path]),loader:'json'}));}}]})).outputFiles[0].text;
 let state='good',requests=[];
 const server=createServer((req,res)=>{
   requests.push(req.url);
   const send=(bytes,type='application/octet-stream',code=200)=>res.writeHead(code,{'Content-Type':type}).end(bytes);
   if(req.url==='/') return send('<!doctype html><script type="module" src="/script.js"></script>','text/html');
   if(req.url==='/script.js')return send(script,'text/javascript');
   if(req.url.endsWith('/manifest.json')){
     if(state==='fallback')return send('',undefined,404);
     return send(JSON.stringify(state==='badmanifest'?{...manifest,version:'wrong'}:manifest),'application/json');
   }
   if(req.url.endsWith('/'+common)) return send(state==='badcommon'&&!req.url.startsWith('/legacy')?Buffer.from('[]'):shared);
   if(req.url==='/legacy/'+projection)return send(raw);
   if(req.url.endsWith('/'+q4)){
     if(state==='missing')return send('',undefined,404);
     if(state==='badprojection'){const bad=Buffer.from(packed);bad[0]^=1;return send(bad);}
     return send(packed);
   }
   return send('',undefined,404);
 }).listen(0,'127.0.0.1');
 await once(server,'listening');t.after(()=>server.close());
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const url='http://127.0.0.1:'+server.address().port;
 for(const scenario of ['good','badcommon','badprojection','badmanifest','missing','fallback']){
   state=scenario;requests=[];
   const ctx=await browser.newContext();const page=await ctx.newPage();
   await page.goto(url); await page.waitForFunction(()=>!!window.run);
   const result=await page.evaluate(()=>run());
   if(scenario==='good'){
     assert.equal(result.ok,true,JSON.stringify(result));
     assert.deepEqual(result.bytes,[...packed]);assert.deepEqual(result.legacy,[]);
     assert.ok(result.events.some(x=>x.action==='Downloading prepacked INT4 model'));
     assert.ok(requests.includes('/onnx-int4/fixture/'+q4));
     await ctx.setOffline(true);
     const saved=await page.evaluate(()=>run());
     assert.equal(saved.ok,true,JSON.stringify(saved)); assert.deepEqual(saved.legacy,[]);
   }else if(scenario==='fallback'){
     assert.equal(result.ok,true,JSON.stringify(result)); assert.deepEqual(result.bytes,[...packed]);
     assert.deepEqual(result.legacy,[common,projection]);
   }else{
     assert.equal(result.ok,false,JSON.stringify(result));assert.deepEqual(result.legacy,[]);
     assert.match(result.error,scenario==='badmanifest'?/manifest/:scenario==='missing'?/HTTP 404|integrity/:/integrity/);
   }
   await ctx.close();
 }
});
