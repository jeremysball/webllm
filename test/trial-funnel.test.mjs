import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {staticTrial, checkPort} from '../scripts/trial-funnel.mjs';

test('a trial must never make another Serve handler public', () => {
  checkPort({TCP:{10000:{HTTPS:true}}});
  assert.throws(() => checkPort({TCP:{8443:{HTTPS:true}}}));
  assert.throws(() => checkPort({Foreground:{id:{Web:{'host.example:8443':{}}}}}));
  assert.throws(() => checkPort(null));
});

test('the public trial serves only the static snapshot under /wllama/', async t => {
  const root = await mkdtemp(join(tmpdir(),'tabrun-test-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'index.html'),'trial');
  const server = await staticTrial(root);
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const res = await fetch(url);
  assert.equal(res.url,url + '/wllama/');
  assert.equal(await res.text(),'trial');
  assert.equal(res.headers.get('Cross-Origin-Opener-Policy'),'same-origin');
  assert.equal(res.headers.get('Cross-Origin-Embedder-Policy'),'require-corp');
  await writeFile(join(root,'added.txt'),'private');
  for (const path of ['api/search','wllama/api/search','wllama/added.txt',
    'wllama/%2e%2e/index.html','wllama/omp-runtime/omp-private.initrd.gz']) {
    assert.equal((await fetch(url + '/' + path)).status,404);
  }
  assert.equal((await fetch(url,{method:'POST'})).status,405);
});
