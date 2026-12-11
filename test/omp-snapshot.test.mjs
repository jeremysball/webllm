import assert from 'node:assert/strict';
import test from 'node:test';
import {captureOMPProject} from '../public/omp-snapshot.js';
const folder = (name,...items)=>({name,kind:'directory',async* values(){yield* items}});
const file = (name,value)=>({name,kind:'file',async getFile(){return new Blob([value])}});
function unpack(buffer) {
 const bytes=new Uint8Array(buffer), dec=new TextDecoder();
 let i=0; const out=new Map();
 while(i<bytes.length) {
   const s=dec.decode(bytes.slice(i,i+110)); assert.equal(s.slice(0,6),'070701');
   const hex=n=>parseInt(s.slice(6+n*8,14+n*8),16);
   const name=dec.decode(bytes.slice(i+110,i+110+hex(11)-1));
   i=(i+110+hex(11)+3)&~3;
   out.set(name,{mode:hex(1),content:dec.decode(bytes.slice(i,i+hex(6)))});
   i=(i+hex(6)+3)&~3;
 }
 return out;
}
test('copies selected nested text exactly, without reading excluded entries or sharing handles',async()=>{
 const denied={kind:'file',name:'.secret',getFile(){assert.fail('read excluded file')}};
 const src=folder('selected',folder('nested',file('test.md','Hello ☀\n')),denied,file('raw.bin',new Uint8Array([0,1,2])),file('private.key','secret'));
 const s=await captureOMPProject(src,'Read nested/test.md');
 const a=unpack(await s.archive.arrayBuffer());
 assert.deepEqual([...s.allowedPaths],['nested/test.md']);
 assert.deepEqual(a.get('tmp/omp-project/nested/test.md'),{mode:0o100444,content:'Hello ☀\n'});
 assert.equal(a.get('tmp/omp-task').content,'Read nested/test.md');
 assert.equal(s.skipped,3);
 assert.equal(a.has('tmp/omp-project/.secret'),false);
 assert.equal(a.has('tmp/omp-project/private.key'),false);
 assert.equal(a.has('tmp/omp-project/raw.bin'),false);
});
test('selection required and aborted snapshot cannot complete',async()=>{
 await assert.rejects(captureOMPProject(null,'x'),/project folder/);
 await assert.rejects(captureOMPProject(folder('x',file('main.js','line')),'y',AbortSignal.abort()),/aborted/i);
});

test('Terminal without a selection gets an empty isolated guest directory',
  async () => {
    const opts = {allowUnselected: true};
    const signal = new AbortController().signal;
    const snapshot = await captureOMPProject(undefined, 'Terminal', signal,
      opts);
    const files = unpack(await snapshot.archive.arrayBuffer());
    assert.deepEqual([...snapshot.allowedPaths], []);
    assert.equal(snapshot.copied, 0);
    assert.deepEqual(files.get('tmp/omp-project'), {
      mode: 0o040755, content: '',
    });
    assert.equal(files.get('tmp/omp-task').content, 'Terminal');
    await assert.rejects(captureOMPProject(folder('empty'), 'Terminal',
      signal, opts), /No readable text files/);
    await assert.rejects(captureOMPProject(undefined, 'Terminal',
      AbortSignal.abort(), opts), /aborted/i);
  });
