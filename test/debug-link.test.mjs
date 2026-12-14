import test from 'node:test';
import assert from 'node:assert/strict';
import {startCollector} from '../tools/benchmark-loop/server.mjs';
import {createRunner} from '../public/benchmark-loop-client.js';
import {privateIPv4,lanKey,seal,open} from '../public/lan-wire.js';
import {runtimeTrace} from '../public/runtime-link.js';

test('LAN envelope authenticates the message and binds replies to a request',async()=>{
  for (const ip of ['10.1.2.3','192.168.0.5','172.31.255.1']) assert.ok(privateIPv4(ip));
  for (const ip of ['127.0.0.1','10.1.2.999','172.32.0.1','10.0.0.1.example',
    '169.254.169.254','192.0.2.1','::1']) assert.ok(!privateIPv4(ip));
  const key=await lanKey('ab'.repeat(16));
  const packet=await seal(key,'request',{code:'ready'});
  assert.deepEqual(await open(key,'request',packet),{code:'ready'});
  await assert.rejects(open(key,'reply',packet));
  await assert.rejects(open(await lanKey('bc'.repeat(16)),'request',packet));
  await assert.rejects(open(key,'request',packet.slice(2)));
  assert.notEqual(packet,await seal(key,'request',{code:'ready'}));
});

test('paired debug channel accepts only fixed events and release IDs', async t => {
  const token='local-test-token';
  const origin='http://127.0.0.1:18774';
  const {server,baseUrl}=await startCollector({enabled:true,port:0,token,
    allowedOrigins:[origin]});
  t.after(()=>server.close());
  const send=(path,data,extra={})=>fetch(baseUrl+path,{
    method:data?'POST':'GET',headers:{authorization:'Bearer '+token,
      'content-type':'application/json',...extra},body:JSON.stringify(data)});
  const release='a'.repeat(64);
  const event={release,code:'connected',ms:0};
  assert.equal((await send('/debug',event,{authorization:'bad'})).status,401);
  assert.equal((await send('/debug',event,{origin:'https://example.org'})).status,403);
  for(const patch of [{prompt:'private'},{ms:-1},{code:'free text'},{release:'url'}]){
    assert.equal((await send('/debug',{...event,...patch})).status,400);
  }
  assert.equal((await send('/debug',event,{origin})).status,201);
  assert.equal((await send('/release',{release},{origin})).status,403);
  assert.equal((await send('/release',{release:'https://example.org'})).status,400);
  assert.equal((await send('/release',{release})).status,200);
  const seen=[];
  const runner=createRunner({baseUrl,token,onContact:id=>seen.push(id)});
  await runner.pollOnce();
  runner.stop();
  await runner.pollOnce();
  assert.deepEqual(seen,[release]);
  const logs=await (await send('/debug')).json();
  assert.equal(logs.events[0].code,'connected');
  assert.equal(logs.events.length,1);
  assert.ok(!JSON.stringify(logs).includes(token));
});

test('GGUF deltas without counts report timing but never fabricate a token rate or leak text', () => {
  const events = [];
  const trace = runtimeTrace((_code, _start, event) => events.push(event),
    'chat', 'fixture.gguf', 'cpu');
  trace.note('prefill');
  trace.observe('cpu');
  trace.noteThreads(2);
  trace.progress({reasoningDelta:'private reasoning'});
  trace.progress({text:'private answer'});
  trace.finish(new AbortController().signal);
  assert.deepEqual(events.map(event => event.phase),
    ['start', 'prefill', 'first-token', 'decode', 'done']);
  const done = events.at(-1);
  assert.equal(done.observed, 'cpu');
  assert.equal(done.threads, 2);
  assert.ok(Number.isSafeInteger(done.firstTokenMs));
  assert.equal(done.tokens, undefined);
  assert.equal(done.tokensPerSec, undefined);
  assert.doesNotMatch(JSON.stringify(events), /private|fixture\.gguf/);
});
