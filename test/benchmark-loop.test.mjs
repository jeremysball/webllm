import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  SCHEMA, PRESET_IDS, validateJobRequest, validateResult,
} from '../tools/benchmark-loop/contract.mjs';
import {createQueue} from '../tools/benchmark-loop/queue.mjs';
import {createCollectorServer} from '../tools/benchmark-loop/server.mjs';
import {createRunner} from '../public/benchmark-loop-client.js';

const TOKEN = 'test-pairing-token-1234567890';

test('contract allows only allowlisted presets and bounded params', () => {
  assert.equal(validateJobRequest({schema: SCHEMA, presetId: 'ping', params: {}}).ok, true);
  assert.equal(validateJobRequest(
    {schema: SCHEMA, presetId: 'synthetic-roundtrip',
     params: {sizes: [16, 64], repetitions: 5, warmup: 2}}).ok, true);
  for (const bad of [
    {schema: 'nope', presetId: 'ping', params: {}},
    {schema: SCHEMA, presetId: 'remote-script', params: {}},
    {schema: SCHEMA, presetId: 'ping', params: {url: 'https://x.test/a.js'}},
    {schema: SCHEMA, presetId: 'ping', params: {shell: 'ls'}},
    {schema: SCHEMA, presetId: 'ping', params: {}, extra: 1},
    {schema: SCHEMA, presetId: 'fixed-benchmark', params: {modelUrl: 'https://x'}},
    {schema: SCHEMA, presetId: 'synthetic-roundtrip', params: {sizes: [99999]}},
    {schema: SCHEMA, presetId: 'synthetic-roundtrip', params: {repetitions: 500}},
  ]) assert.equal(validateJobRequest(bad).ok, false, JSON.stringify(bad));
  assert.ok(PRESET_IDS.includes('ping'));
});

test('contract rejects transported prompt/token/path/UA/credential material', () => {
  const base = {schema: SCHEMA, resultId: 'r1', jobId: 'j1', presetId: 'ping',
    status: 'complete', startedAt: 1, finishedAt: 2, metrics: {ms: 3}};
  assert.equal(validateResult(base).ok, true);
  for (const extra of [
    {userAgent: 'Mozilla/5.0'}, {user_agent: 'x'}, {prompt: 'hi'}, {tokens: [1, 2]},
    {tokenIds: [1]}, {filePath: ['/', 'home/x/model'].join('')},
    {path: ['/', 'etc/passwd'].join('')},
    {password: 'hunter2'}, {secret: 's'}, {deviceId: 'abc'}, {url: 'https://x'},
    {rawLog: 'line'}, {logs: []}, {outputText: 'hello'},
  ]) assert.equal(validateResult({...base, ...extra}).ok, false, Object.keys(extra)[0]);
  // Forbidden keys nested inside metrics are also rejected.
  assert.equal(validateResult({...base, metrics: {prompt: 'hi'}}).ok, false);
  // String metrics are not structured metrics.
  assert.equal(validateResult({...base, metrics: {note: 'free text'}}).ok, false);
  // Oversized payloads are rejected.
  const big = {metrics: Object.fromEntries(Array.from({length: 500}, (_, i) => ['m' + i, i]))};
  assert.equal(validateResult({...base, ...big}).ok, false);
});

function makeQueue(options = {}) {
  let now = 1000;
  const q = createQueue({now: () => now, token: TOKEN,
    allowedOrigins: ['http://127.0.0.1:18774'], ...options});
  return {q, advance: (ms) => { now += ms; }, getNow: () => now};
}
const auth = {token: TOKEN};

test('queue leases with expiry and rejects expired submissions', () => {
  const {q, advance} = makeQueue();
  const en = q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, {token: TOKEN});
  assert.equal(en.ok, true);
  const lease = q.leaseNext({token: TOKEN});
  assert.equal(lease.job.id, en.job.id);
  advance(120000); // past default lease, before? job TTL default 300s -> still leased-expired
  q.sweep();
  const again = q.leaseNext({token: TOKEN});
  assert.ok(again, 'expired lease returns to pending');
  const res = {schema: SCHEMA, resultId: 'r-lease-1', jobId: en.job.id,
    leaseId: again.job.leaseId,
    presetId: 'ping', status: 'complete', metrics: {ms: 1}};
  assert.equal(q.submitResult(res, {token: TOKEN}).ok, true);
});

test('queue is idempotent: duplicate delivery suppressed, conflict rejected', () => {
  const {q} = makeQueue();
  const en = q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, {token: TOKEN});
  const lease = q.leaseNext({token: TOKEN});
  const res = {schema: SCHEMA, resultId: 'r-dup', jobId: en.job.id,
    leaseId: lease.job.leaseId,
    presetId: 'ping', status: 'complete', metrics: {ms: 5}};
  assert.deepEqual(q.submitResult(res, {token: TOKEN}).ok, true);
  const dup = q.submitResult(res, {token: TOKEN});
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  const conflict = q.submitResult({...res, metrics: {ms: 999}}, {token: TOKEN});
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'result-conflict');
  assert.equal(q.listResults().length, 1);
});

test('queue enforces auth and origin scope', () => {
  const {q} = makeQueue();
  assert.equal(q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}},
    {token: 'wrong'}).ok, false);
  assert.equal(q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}},
    {token: TOKEN, origin: 'https://evil.example'}).ok, false);
  assert.equal(q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}},
    {token: TOKEN, origin: 'http://127.0.0.1:18774'}).ok, true);
});

test('retryable failures requeue with backoff up to the bound, then fail', () => {
  const {q, advance} = makeQueue();
  const en = q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, {token: TOKEN});
  for (let attempt = 1; attempt <= 3; attempt++) {
    const lease = q.leaseNext({token: TOKEN});
    const res = {schema: SCHEMA, resultId: 'r-retry-' + attempt, jobId: en.job.id,
      leaseId: lease.job.leaseId,
      presetId: 'ping', status: 'failed', errorCode: 'timeout', metrics: {}};
    const out = q.submitResult(res, {token: TOKEN});
    assert.equal(out.ok, true);
    if (attempt < 3) {
      // Backoff has not elapsed: nothing leases yet.
      assert.equal(q.leaseNext({token: TOKEN}), null);
      advance(10000);
    }
  }
  assert.equal(q.leaseNext({token: TOKEN}), null);
  assert.equal(q.getJob(en.job.id).status, 'failed');
});

test('cancellation stops leasing and rejects late results', () => {
  const {q} = makeQueue();
  const en = q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, {token: TOKEN});
  assert.equal(q.cancelJob(en.job.id, {token: TOKEN}).ok, true);
  assert.equal(q.leaseNext({token: TOKEN}), null);
  const res = {schema: SCHEMA, resultId: 'r-cancel', jobId: en.job.id,
    presetId: 'ping', status: 'complete', metrics: {}};
  assert.equal(q.submitResult(res, {token: TOKEN}).ok, false);
});

test('offline export/import round-trips and rejects tampered state', () => {
  const a = makeQueue();
  const en = a.q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, {token: TOKEN});
  const lease = a.q.leaseNext({token: TOKEN});
  a.q.submitResult({schema: SCHEMA, resultId: 'r-off', jobId: en.job.id,
    leaseId: lease.job.leaseId,
    presetId: 'ping', status: 'complete', metrics: {ms: 9}}, {token: TOKEN});
  const state = a.q.exportState();
  const b = makeQueue();
  const imp = b.q.importState(state, {token: TOKEN});
  assert.equal(imp.ok, true);
  assert.equal(b.q.listResults().length, 1);
  const tampered = JSON.parse(JSON.stringify(state));
  tampered.results[0].metrics.prompt = 'leak';
  assert.equal(b.q.importState(tampered, {token: TOKEN}).ok, false);
});

async function withServer(fn, queueOptions = {}) {
  const {q} = makeQueue(queueOptions);
  const server = createCollectorServer({queue: q, token: TOKEN,
    allowedOrigins: ['http://127.0.0.1:18774']});
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn({q, base}); }
  finally { await new Promise(r => server.close(r)); }
}

test('HTTP collector: auth failure, enqueue -> lease -> result -> next preset', async () => {
  await withServer(async ({base}) => {
    const noAuth = await fetch(base + '/jobs', {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({})});
    assert.equal(noAuth.status, 401);
    const auth = {authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json',
      origin: 'http://127.0.0.1:18774'};
    const en1 = await (await fetch(base + '/jobs', {method: 'POST', headers: auth,
      body: JSON.stringify({schema: SCHEMA, presetId: 'ping', params: {}})})).json();
    const en2 = await (await fetch(base + '/jobs', {method: 'POST', headers: auth,
      body: JSON.stringify({schema: SCHEMA, presetId: 'ping', params: {}})})).json();
    const lease1 = await (await fetch(base + '/jobs/next', {headers: auth})).json();
    assert.equal(lease1.job.id, en1.id);
    const malformed = await fetch(base + '/jobs/' + en1.id + '/lease/renew', {
      method: 'POST', headers: auth, body: 'null',
    });
    assert.equal(malformed.status, 400);
    const sub = await fetch(base + '/results', {method: 'POST', headers: auth,
      body: JSON.stringify({schema: SCHEMA, resultId: 'http-r1', jobId: en1.id,
        leaseId: lease1.job.leaseId,
        presetId: 'ping', status: 'complete', metrics: {ms: 7}})});
    assert.equal(sub.status, 201);
    const lease2 = await (await fetch(base + '/jobs/next', {headers: auth})).json();
    assert.equal(lease2.job.id, en2.id, 'next preset after first result');
    const badOrigin = await fetch(base + '/jobs/next',
      {headers: {...auth, origin: 'https://evil.example'}});
    assert.equal(badOrigin.status, 403);
  });
});

test('runner polls only when enabled and visible, submits with bounded retries', async () => {
  const calls = [];
  const sleeps = [];
  let failNext = true;
  const storage = new Map();
  const job = {id: 'job-runner-1', presetId: 'ping', params: {}, leaseId: 'l1'};
  const fetchImpl = async (url, init = {}) => {
    calls.push({url, method: init.method ?? 'GET'});
    if (url.endsWith('/jobs/next')) {
      return {ok: true, status: 200, json: async () => ({job}),
        text: async () => ''};
    }
    if (url.endsWith('/results')) {
      if (failNext) { failNext = false; return {ok: false, status: 503, json: async () => ({}), text: async () => ''}; }
      return {ok: true, status: 201, json: async () => ({ok: true}), text: async () => ''};
    }
    throw new Error(url);
  };
  let hidden = true;
  const runner = createRunner({
    baseUrl: 'http://127.0.0.1:8797', token: TOKEN, fetchImpl,
    handlers: {ping: async () => ({status: 'complete', metrics: {ms: 3}})},
    storage: {get: k => storage.get(k), set: (k, v) => storage.set(k, v), delete: k => storage.delete(k)},
    sleep: async (ms) => { sleeps.push(ms); },
    isHidden: () => hidden,
    now: () => 1000,
  });
  // Hidden tab: no network at all.
  assert.equal((await runner.pollOnce()).status, 'paused-hidden');
  assert.equal(calls.length, 0);
  hidden = false;
  const out = await runner.pollOnce();
  assert.equal(out.status, 'submitted');
  assert.ok(sleeps.length >= 1, 'first 503 retried with backoff');
  assert.ok(calls.some(c => c.url.endsWith('/results')));
  // Stopped runner never polls again.
  runner.stop();
  const before = calls.length;
  assert.equal((await runner.pollOnce()).status, 'stopped');
  assert.equal(calls.length, before);
});

test('disabled runner makes zero requests (normal mode proof)', async () => {
  let fetches = 0;
  const runner = createRunner({
    baseUrl: 'http://127.0.0.1:8797', token: TOKEN,
    fetchImpl: async () => { fetches++; throw new Error('must not fetch'); },
    handlers: {}, enabled: false,
  });
  assert.equal((await runner.pollOnce()).status, 'disabled');
  assert.equal(fetches, 0);
});

test('runner rejects non-loopback http base URLs', () => {
  assert.throws(() => createRunner({
    baseUrl: 'http://192.168.1.20:8797', token: TOKEN,
    fetchImpl: async () => {}, handlers: {},
  }), /loopback/);
  // https does not widen the guarantee: the pairing token must never be
  // sent to a non-loopback host, whatever the scheme.
  assert.throws(() => createRunner({
    baseUrl: 'https://attacker-collector.example:8797', token: TOKEN,
    fetchImpl: async () => {}, handlers: {},
  }), /loopback/);
  assert.throws(() => createRunner({
    baseUrl: 'https://192.168.1.20:8797', token: TOKEN,
    fetchImpl: async () => {}, handlers: {},
  }), /loopback/);
  for (const ok of ['http://127.0.0.1:8797', 'http://localhost:8797',
    'http://[::1]:8797', 'https://127.0.0.1:8797', 'https://localhost:8797']) {
    assert.doesNotThrow(() => createRunner({
      baseUrl: ok, token: TOKEN, fetchImpl: async () => {}, handlers: {},
    }), ok);
  }
});

test('queue lease covers the job timeoutMs and renews while running', () => {
  const {q, advance, getNow} = makeQueue({leaseMs: 10000, jobTtlMs: 1000000});
  const en = q.enqueue({schema: SCHEMA, presetId: 'fixed-benchmark',
    params: {timeoutMs: 120000}}, auth);
  assert.equal(en.ok, true);
  const lease = q.leaseNext(auth).job;
  // The fixed 30s lease used to expire long before a 120s job could finish.
  advance(45000);
  const renewed = q.renewLease(en.job.id, lease.leaseId, auth);
  assert.equal(renewed.ok, true);
  assert.ok(renewed.job.leasedUntil > lease.leasedUntil);
  advance(100000); // 145s in: past the old lease, inside the renewed one
  const out = q.submitResult({schema: SCHEMA, resultId: 'r-long', jobId: en.job.id,
    leaseId: lease.leaseId, presetId: 'fixed-benchmark', status: 'complete',
    metrics: {ms: 1}, startedAt: getNow() - 100000, finishedAt: getNow()}, auth);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(q.getJob(en.job.id).status, 'done');
});

test('queue rejects stale and unleased holders, accepts the current lease', () => {
  const {q, advance} = makeQueue({leaseMs: 10000});
  const en = q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, auth);
  const first = q.leaseNext(auth).job;
  assert.equal(q.renewLease(en.job.id, 'not-the-lease', auth).code, 'lease-mismatch');
  advance(11000); // first lease lapses; job returns to pending
  const second = q.leaseNext(auth).job;
  assert.notEqual(second.leaseId, first.leaseId);
  const stale = {schema: SCHEMA, resultId: 'r-stale', jobId: en.job.id,
    leaseId: first.leaseId, presetId: 'ping', status: 'complete', metrics: {ms: 1}};
  const rejected = q.submitResult(stale, auth);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'lease-mismatch');
  assert.equal(q.getJob(en.job.id).status, 'leased', 'stale result must not complete the job');
  assert.equal(q.listResults().length, 0);
  assert.equal(q.renewLease(en.job.id, first.leaseId, auth).ok, false);
  // A result with no lease identity is not accepted for a leased job.
  const anonymous = {...stale, resultId: 'r-anon'};
  delete anonymous.leaseId;
  assert.equal(q.submitResult(anonymous, auth).code, 'lease-mismatch');
  const current = {...stale, resultId: 'r-current', leaseId: second.leaseId};
  assert.equal(q.submitResult(current, auth).ok, true);
  // Idempotent offline retry of that exact result still succeeds after
  // the lease is consumed.
  assert.equal(q.submitResult(current, auth).duplicate, true);
});

test('offline export/import round-trips a live lease (renew + submit)', () => {
  const a = makeQueue({leaseMs: 10000});
  const en = a.q.enqueue({schema: SCHEMA, presetId: 'ping', params: {}}, auth);
  const lease = a.q.leaseNext(auth).job;
  const b = makeQueue({leaseMs: 10000});
  assert.equal(b.q.importState(a.q.exportState(), auth).ok, true);
  assert.equal(b.q.getJob(en.job.id).leaseId, lease.leaseId);
  b.advance(9000);
  assert.equal(b.q.renewLease(en.job.id, lease.leaseId, auth).ok, true);
  b.advance(9000); // 18s in: beyond the original 10s lease, inside the renewal
  const out = b.q.submitResult({schema: SCHEMA, resultId: 'r-offlease',
    jobId: en.job.id, leaseId: lease.leaseId, presetId: 'ping',
    status: 'complete', metrics: {ms: 2}}, auth);
  assert.equal(out.ok, true, JSON.stringify(out));
});

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('client/server lease roundtrip: heartbeat renewal + offline submit retry', async () => {
  await withServer(async ({q, base}) => {
    const headers = {authorization: 'Bearer ' + TOKEN,
      'content-type': 'application/json'};
    const en = await (await fetch(base + '/jobs', {method: 'POST', headers,
      body: JSON.stringify({schema: SCHEMA, presetId: 'ping', params: {}})})).json();
    let renewals = 0;
    let resultAttempts = 0;
    const fetchImpl = async (url, init = {}) => {
      if (url.includes('/lease/renew')) renewals++;
      if (url.endsWith('/results')) {
        resultAttempts++;
        if (resultAttempts === 1) throw new Error('collector offline');
      }
      return fetch(url, init);
    };
    const runner = createRunner({
      baseUrl: base, token: TOKEN, fetchImpl,
      handlers: {ping: async () => {
        await realSleep(700); // longer than two 300ms leases
        return {status: 'complete', metrics: {ms: 3}};
      }},
      backoffMs: 20, leaseRenewMs: 80,
    });
    const out = await runner.pollOnce();
    assert.equal(out.status, 'submitted', JSON.stringify(out));
    assert.equal(resultAttempts, 2, 'first (offline) submission retried');
    assert.ok(renewals >= 2, `lease renewed while handler ran (${renewals})`);
    assert.equal(q.getJob(en.id).status, 'done');
    assert.equal(q.listResults().length, 1);
    assert.ok(q.listResults()[0].leaseId, 'submitted result carries its lease');
  }, {leaseMs: 300});
});

test('runner timeout serializes handlers: no overlap, timeout result submitted', async () => {
  const submitted = [];
  let leaseFetches = 0;
  let concurrent = 0;
  let maxConcurrent = 0;
  const jobs = [
    {id: 'job-slow', presetId: 'ping', params: {timeoutMs: 40}, leaseId: 'l-slow'},
    {id: 'job-next', presetId: 'ping', params: {timeoutMs: 40}, leaseId: 'l-next'},
  ];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/jobs/next')) {
      leaseFetches++;
      const job = jobs.shift();
      return {ok: !!job, status: job ? 200 : 204,
        json: async () => ({job}), text: async () => ''};
    }
    if (url.endsWith('/results')) {
      submitted.push(JSON.parse(init.body));
      return {ok: true, status: 201, json: async () => ({ok: true}), text: async () => ''};
    }
    throw new Error(url);
  };
  const runner = createRunner({
    baseUrl: 'http://127.0.0.1:8797', token: TOKEN, fetchImpl,
    handlers: {ping: async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      try {
        await realSleep(150); // ignores the abort signal entirely
        return {status: 'complete', metrics: {ms: 1}};
      } finally { concurrent--; }
    }},
  });
  const first = runner.pollOnce();
  await realSleep(80); // timeout (40ms) fired; slow handler still running
  const during = await runner.pollOnce();
  assert.equal(during.status, 'busy', 'second poll must not lease while handler runs');
  assert.equal(leaseFetches, 1);
  const out = await first;
  assert.equal(out.status, 'submitted');
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].errorCode, 'timeout');
  assert.equal(submitted[0].leaseId, 'l-slow');
  assert.equal(maxConcurrent, 1);
  // The next poll proceeds only after the timed-out handler settled.
  assert.equal((await runner.pollOnce()).status, 'submitted');
  assert.equal(maxConcurrent, 1);
});

test('runner Stop aborts the in-flight handler and submits nothing', async () => {
  let aborted = false;
  let resultPosts = 0;
  const job = {id: 'job-stop', presetId: 'ping', params: {}, leaseId: 'l-stop'};
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/jobs/next')) {
      return {ok: true, status: 200, json: async () => ({job}), text: async () => ''};
    }
    if (url.endsWith('/results')) {
      resultPosts++;
      return {ok: true, status: 201, json: async () => ({ok: true}), text: async () => ''};
    }
    if (url.includes('/lease/renew')) {
      return {ok: true, status: 200, json: async () => ({ok: true}), text: async () => ''};
    }
    throw new Error(url);
  };
  const runner = createRunner({
    baseUrl: 'http://127.0.0.1:8797', token: TOKEN, fetchImpl,
    handlers: {ping: async (_params, {signal}) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 5000);
        signal.addEventListener('abort', () => {
          aborted = true;
          clearTimeout(timer);
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        }, {once: true});
      });
      return {status: 'complete', metrics: {}};
    }},
  });
  const running = runner.pollOnce();
  await realSleep(40);
  runner.stop();
  const out = await running;
  assert.equal(out.status, 'stopped');
  assert.equal(aborted, true, 'Stop must abort the handler signal');
  assert.equal(resultPosts, 0, 'stopped run submits no result (lease lapses server-side)');
});

test('production app shell does not auto-load the collector client', async () => {
  const {readFile} = await import('node:fs/promises');
  const app = await readFile('public/app.js', 'utf8');
  // The client module must only be reached through the explicit connect
  // action; the initial bundle must not contain collector polling code.
  assert.ok(!app.includes('/jobs/next'), 'app.js must not poll the collector eagerly');
  assert.ok(!app.includes('8797'), 'app.js must not hardcode a collector endpoint');
});

test('browser origins require opt-in and preflight reflects only an allowed origin', async () => {
  const origin = 'http://127.0.0.1:18774';
  const q = createQueue({token:TOKEN});
  assert.equal(q.enqueue({presetId:'ping', params:{}}, {token:TOKEN,origin}).code,'forbidden-origin');
  const server = createCollectorServer({queue:q,token:TOKEN,allowedOrigins:[origin]});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/jobs/next';
    const ok = await fetch(url,{method:'OPTIONS',headers:{origin}});
    assert.equal(ok.status,204);
    assert.equal(ok.headers.get('access-control-allow-origin'),origin);
    assert.equal((await fetch(url,{method:'OPTIONS',headers:{origin:'https://example.org'}})).status,403);
  } finally {server.close();}
});
