import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Exercise a non-UTC default timezone without changing the production locale.
const previousTZ = process.env.TZ;
process.env.TZ = 'Asia/Kathmandu';
after(() => {
  if (previousTZ === undefined) delete process.env.TZ;
  else process.env.TZ = previousTZ;
});
const { trackGeneration } = await import('../public/generation.js');
const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function element(tag) {
  return {
    tag, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren() { this.children.length = 0; },
    get childElementCount() { return this.children.length; },
  };
}

for (const mode of ['Chat', 'Terminal/OMP']) {
  test(`${mode} keeps local event times separate from elapsed time`, t => {
    const DateImpl = Date;
    const start = Date.parse('2026-04-02T12:03:04.321Z');
    const earlier = start - 3_600_000;
    const later = start + 7_200_000;
    const step = 137;
    let wall = start, elapsed = 0;
    function sample() {
      const instant = wall;
      wall += step;
      return instant;
    }
    globalThis.Date = class extends DateImpl {
      constructor(...args) { super(...(args.length ? args : [sample()])); }
      static now() { return sample(); }
    };
    globalThis.document = { createElement: element };
    let tracker;
    t.after(() => {
      tracker?.finish('Done');
      globalThis.Date = DateImpl;
      delete globalThis.document;
    });
    t.mock.timers.enable({ apis: ['setInterval'] });
    t.mock.method(performance, 'now', () => elapsed);

    const chat = mode === 'Chat';
    let thinking;
    const label = chat ? 'K2 · WebAssembly' : 'Linux terminal';
    const options = chat ? { showThinking: text => { thinking = text; } }
      : { phaseInMetrics: false };
    const metrics = element('p');
    const list = element('ol');
    const activity = { querySelector: () => list };
    tracker = trackGeneration(label, metrics, activity, options);
    const [request] = list.children;

    function expectStamp(node, instant, title) {
      const [time, separatorAndLabel] = node.children;
      assert.equal(time.tag, 'time');
      assert.equal(time.dateTime, new DateImpl(instant).toISOString());
      assert.equal(time.textContent, clock.format(instant));
      assert.equal(separatorAndLabel, ' · ' + title);
    }

    expectStamp(request, start, label);
    assert.equal(wall, start + step);
    activity.open = true;
    wall = earlier;
    elapsed = 1250;
    tracker.phase('Prefilling');
    tracker.phase('Prefilling');
    elapsed = 3000;
    tracker.update({ tokens: 1, reasoningDelta: 'Local thinking' });
    elapsed = 4250;
    t.mock.timers.tick(200);

    const [started, phase, first, reasoning] = list.children;
    expectStamp(started, start, label);
    expectStamp(phase, earlier, 'Prefilling');
    expectStamp(first, earlier + step, 'First token observed');
    if (chat) {
      assert.equal(thinking, 'Local thinking');
      assert.equal(reasoning, undefined);
      assert.match(metrics.textContent, /Prefilling/);
    } else {
      const [summary, pre] = reasoning.children[0].children;
      expectStamp(summary, earlier + 2 * step, 'Thinking · local model');
      assert.equal(pre.textContent, 'Local thinking');
      assert.doesNotMatch(metrics.textContent, /Prefilling/);
    }
    assert.equal(wall, earlier + (chat ? 2 : 3) * step);
    assert.match(metrics.textContent, /4\.3 s elapsed.*First token 3\.0 s/);
    assert.equal(request.children[2].textContent, ' · 4.25s running');
    assert.equal(phase.children[2].textContent, ' · 3.00s running');

    wall = later;
    tracker.record('error', 'Fixture', 'Local detail');
    elapsed = 5000;
    tracker.finish('Done');
    const [detail, done] = list.children.slice(-2);
    const [summary, pre] = detail.children[0].children;
    expectStamp(summary, later, 'Error · Fixture');
    assert.equal(pre.textContent, 'Local detail');
    expectStamp(done, later + step, 'Done');
    assert.equal(wall, later + 2 * step);
    assert.equal(request.children[2].textContent, ' · 5.00s');
    assert.equal(phase.children[2].textContent, ' · 3.75s');
    assert.match(metrics.textContent, /5\.0 s elapsed.*First token 3\.0 s/);
  });
}
