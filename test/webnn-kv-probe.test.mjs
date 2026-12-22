import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compareKV} from '../public/components/webnn-kv-probe.ts';

function fixture(fail, reverse = false) {
  const report = {}, calls = [], lifecycle = [], live = new Set();
  const abort = new AbortController();
  let now = 0;
  function tensor(location, value) {
    const t = {location, value, get data() {
      assert.equal(location, 'cpu');
      return new Uint8Array(8);
    }, dispose() { assert.ok(live.delete(t)); }};
    live.add(t);
    return t;
  }
  const run = () => compareKV({report, reverse, signal:abort.signal,
    clock:() => now, checkpoint:async () => {}, resetDispatch() {},
    reportDispatch:() => fail === 'device' ?
      {calls:1, callsWithDevices:1, devices:['cpu']} : undefined,
    outputNames:['present.k'], logitsView:t => t.value,
    makeInputs(tokens, past, previous) {
      return {tok:tensor('cpu', [tokens.slice(), past]),
        k:previous?.['present.k'] ?? tensor('cpu', [])};
    },
    async createSession(arm) {
      if (fail === 'compile' && arm === 'resident') {
        throw new DOMException('rejected', 'NotSupportedError');
      }
      lifecycle.push('start:' + arm);
      now += 50000;
      return {async run(feeds) {
        const [tokens, past] = feeds.tok.value;
        calls.push({arm, tokens, past, prev:feeds.k.location});
        if (fail === 'abort' && past === 34) abort.abort();
        const resident = arm === 'resident';
        now += past < 35 ? 9000 : resident ? 350 : 2500;
        return {logits:tensor('cpu', resident && fail === 'drift' ?
          [0, 2] : [2, 0]), 'present.k':tensor(resident && fail !== 'binding' ?
          'ml-tensor' : 'cpu', [])};
      }, release() {
        assert.equal(live.size, 0);
        lifecycle.push('end:' + arm);
      }};
    },
  });
  return {report, calls, lifecycle, run};
}

for (const reverse of [false, true]) {
  test(`identical histories and decode waits, reverse=${reverse}`, async () => {
    const f = fixture(null, reverse), r = await f.run();
    const order = reverse ? ['resident','host'] : ['host','resident'];
    assert.deepEqual(f.lifecycle, order.flatMap(a => ['start:'+a,'end:'+a]));
    assert.deepEqual(f.calls.slice(0,8).map(c => c.tokens),
      f.calls.slice(8).map(c => c.tokens));
    assert.deepEqual(f.calls.slice(8).map(c => c.past),
      [0,32,33,34,35,36,37,38]);
    assert.ok(f.calls.filter(c => c.arm === 'resident' && c.past)
      .every(c => c.prev === 'ml-tensor'));
    assert.equal(r.host.setupMs, 50000);
    assert.equal(r.valid, true);
    assert.match(r.deviceEvidence, /^unknown/);
    assert.equal(r.compare.length, 8);
    assert.deepEqual([r.host.medianMs,r.resident.medianMs], [2500,350]);
    assert.deepEqual(r.host.samples.map(s => s.hostKVBytes), [8,8,8,8]);
    assert.deepEqual(r.resident.samples.map(s => s.hostKVBytes), [0,0,0,0]);
  });
}

test('drift invalidates otherwise faster decode', async () => {
  const r = await fixture('drift').run();
  assert.equal(r.valid, false);
  assert.ok(r.compare.every(c => !c.topIdMatches && c.violations === 2));
});
for (const [fail, decision] of [
  ['binding','unsupported output binding'],
  ['device','unsupported observed device route'],
  ['compile','unsupported resident session configuration'],
  ['abort','insufficient measurements'],
]) test(fail, async () => {
  const f = fixture(fail);
  await assert.rejects(f.run());
  assert.equal(f.report.decision, decision);
  if (fail === 'binding') {
    assert.equal(f.report.resident.unsupported.hostKVBytes, 8);
    assert.equal(f.report.resident.unsupported.kvLocations.cpu, 1);
  } else if (fail === 'device') {
    assert.deepEqual(f.report.host.unsupported.dispatch.devices, ['cpu']);
  }
  assert.equal(f.lifecycle.at(-1), fail === 'binding' ?
    'end:resident' : 'end:host');
});
