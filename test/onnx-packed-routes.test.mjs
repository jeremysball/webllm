import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import manifest from '../public/k2-packed-manifest.json' with {type:'json'};
const base='/wllama/onnx-int4/'+manifest.version+'/';
async function listen(t,enabled){
 const proc=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0',WEBLLM_ENABLE_PREPACKED:enabled?'1':'0'}});
 t.after(()=>proc.kill());
 const [ready]=await once(proc.stdout,'data');
 return 'http://'+String(ready).match(/127\.0\.0\.1:\d+/)[0];
}
test('canonical packed files are opt-in and only the manifest can name served assets',{timeout:15000},async t=>{
 const disabled=await listen(t,false);
 assert.equal((await fetch(disabled+base+'manifest.json')).status,404);
 const origin=await listen(t,true);
 assert.deepEqual(await (await fetch(origin+base+'manifest.json')).json(),manifest);
 assert.match(await (await fetch(origin+base+'LICENSE')).text(),/Apache License/);
 assert.match(await (await fetch(origin+base+'NOTICE')).text(),/IFM/);
 for(const url of ['model.onnx','layout.json','server.mjs','../NOTICE','bogus.txt','','%2e%2e%2fserver.mjs'])
   assert.equal((await fetch(origin+base+url)).status,404,url);
 for(const file of manifest.files){
   const head=await fetch(origin+base+file.path,{method:'HEAD'});
   assert.equal(head.status,200,file.path); assert.equal(Number(head.headers.get('content-length')),file.bytes,file.path);
 }
 const file=manifest.files.find(f=>f.bytes===3072);
 const response=await fetch(origin+base+file.path);
 assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),file.sha256);
 const ranged=await fetch(origin+base+file.path,{headers:{Range:'bytes=0-31'}});
 assert.equal(ranged.status,206);
 assert.equal(ranged.headers.get('content-range'),'bytes 0-31/'+file.bytes);
 assert.equal((await ranged.arrayBuffer()).byteLength,32);
 assert.equal((await fetch(origin+base+file.path,{headers:{Range:'bytes=0-999999999'}})).status,416);
 const posted=await fetch(origin+base+file.path,{method:'POST'});
 assert.equal(posted.status,404);
});
