import assert from 'node:assert/strict';
import { test } from 'node:test';
import { throttled } from '../public/components/throttle.ts';

function clock() {
  const timers = [];
  return {
    timers,
    schedule: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    cancel: id => { timers[id - 1] = undefined; },
    fire() { for (const t of timers.splice(0)) t?.fn(); },
  };
}

test('a burst of triggers runs once per window', () => {
  const c = clock();
  let runs = 0;
  const t = throttled(() => { runs += 1; }, 250, c.schedule, c.cancel);
  for (let i = 0; i < 50; i += 1) t.trigger();
  assert.equal(runs, 0);
  assert.equal(c.timers.length, 1);
  assert.equal(c.timers[0].ms, 250);
  c.fire();
  assert.equal(runs, 1);
});

test('a trigger after the window schedules a new run', () => {
  const c = clock();
  let runs = 0;
  const t = throttled(() => { runs += 1; }, 250, c.schedule, c.cancel);
  t.trigger();
  c.fire();
  t.trigger();
  c.fire();
  assert.equal(runs, 2);
});

test('cancel drops a pending run and allows a later one', () => {
  const c = clock();
  let runs = 0;
  const t = throttled(() => { runs += 1; }, 250, c.schedule, c.cancel);
  t.trigger();
  t.cancel();
  c.fire();
  assert.equal(runs, 0);
  t.trigger();
  c.fire();
  assert.equal(runs, 1);
});
