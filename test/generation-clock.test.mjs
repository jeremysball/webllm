import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Start in a non-UTC zone. Tests switch zones to prove stamps ignore them.
const previousTZ = process.env.TZ;
process.env.TZ = 'Asia/Kathmandu';
after(() => {
  if (previousTZ === undefined) delete process.env.TZ;
  else process.env.TZ = previousTZ;
});
const { trackGeneration } = await import('../public/generation.js');

function element(tag) {
  return {
    tag, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren() { this.children.length = 0; },
    get childElementCount() { return this.children.length; },
  };
}

// Each stamped row begins with its <time> element.
function timeOf(node) {
  const [time] = node.children;
  assert.equal(time.tag, 'time');
  return time;
}

// The test owns performance.now(). The run starts at a non-zero origin so
// stamps must subtract it, never read the raw clock.
const origin = 12345.5;
function start(t, chat, label) {
  let elapsed = origin;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setInterval'] });
  globalThis.document = { createElement: element };
  const list = element('ol');
  const metrics = element('p');
  const activity = { querySelector: () => list };
  const options = chat ? { showThinking: () => {} }
    : { phaseInMetrics: false };
  const tracker = trackGeneration(label, metrics, activity, options);
  t.after(() => {
    tracker.finish('Done');
    delete globalThis.document;
  });
  return {
    tracker, list, metrics, activity,
    at(ms) { elapsed = origin + ms; },
  };
}

for (const chat of [true, false]) {
  const mode = chat ? 'Chat' : 'Terminal/OMP';
  const label = chat ? 'K2 · WebAssembly' : 'Linux terminal';

  test(`${mode} shows ':SS' under a minute, then 'M:SS'`, t => {
    const { tracker, list, at } = start(t, chat, label);
    const cases = [
      [0, ':00', 'PT0S', '0 seconds into this run'],
      [999, ':00', 'PT0S', '0 seconds into this run'],
      [1000, ':01', 'PT1S', '1 second into this run'],
      [3000, ':03', 'PT3S', '3 seconds into this run'],
      [10000, ':10', 'PT10S', '10 seconds into this run'],
      [59999, ':59', 'PT59S', '59 seconds into this run'],
      [60000, '1:00', 'PT1M0S', '1 minute into this run'],
      [64999, '1:04', 'PT1M4S', '1 minute 4 seconds into this run'],
      [3600000, '60:00', 'PT60M0S', '60 minutes into this run'],
    ];
    const rows = cases.map(([ms], index) => {
      at(ms);
      tracker.phase('Step ' + String(index));
      return list.children.at(-1);
    });
    cases.forEach(([ms, text, iso, spoken], index) => {
      const time = timeOf(rows[index]);
      assert.deepEqual([time.textContent, time.dateTime, time.title],
        [text, iso, spoken], `${String(ms)} ms`);
    });
  });

  test(`${mode} keeps each stamp fixed after its row is created`, t => {
    const { tracker, list, at } = start(t, chat, label);
    at(1250); tracker.phase('Prefilling');
    at(3000); tracker.update({ tokens: 1 });
    at(61000); tracker.phase('Decoding');
    at(125000); t.mock.timers.tick(200);
    tracker.finish('Done');
    const rows = [...list.children];
    assert.deepEqual(rows.map(row => timeOf(row).textContent),
      [':00', ':01', ':03', '1:01', '2:05']);
    assert.deepEqual(rows.map(row => timeOf(row).dateTime),
      ['PT0S', 'PT1S', 'PT3S', 'PT1M1S', 'PT2M5S']);
  });

  test(`${mode} stamps the summary of an expandable detail row`, t => {
    const { tracker, list, at } = start(t, chat, label);
    at(2999);
    tracker.record('error', 'Fixture', 'Local detail');
    const [details] = list.children.at(-1).children;
    const [summary] = details.children;
    assert.equal(summary.tag, 'summary');
    const time = timeOf(summary);
    assert.deepEqual([time.textContent, time.dateTime],
      [':02', 'PT2S']);
  });

  test(`${mode} never shows a negative or non-numeric stamp`, t => {
    const { tracker, list } = start(t, chat, label);
    for (const [index, bad] of [-5, Number.NaN].entries()) {
      t.mock.method(performance, 'now', () => bad);
      tracker.phase('Odd clock ' + String(index));
      const time = timeOf(list.children.at(-1));
      assert.deepEqual([time.textContent, time.dateTime],
        [':00', 'PT0S']);
    }
  });

  test(`${mode} ignores wall-clock jumps and time zone changes`, t => {
    const RealDate = Date;
    const savedTZ = process.env.TZ;
    let wall = RealDate.parse('2026-04-02T12:03:04.321Z');
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [wall])); }
      static now() { return wall; }
    };
    t.after(() => {
      globalThis.Date = RealDate;
      process.env.TZ = savedTZ;
    });
    const { tracker, list, at } = start(t, chat, label);
    at(3000);
    wall = RealDate.parse('2026-03-01T06:00:00Z');
    process.env.TZ = 'America/New_York';
    tracker.phase('Jumped back');
    at(10000);
    wall = RealDate.parse('2027-11-07T09:30:00Z');
    process.env.TZ = 'Pacific/Auckland';
    tracker.phase('Jumped forward');
    const rows = [...list.children];
    assert.deepEqual(rows.map(row => timeOf(row).textContent),
      [':00', ':03', ':10']);
    assert.deepEqual(rows.map(row => timeOf(row).dateTime),
      ['PT0S', 'PT3S', 'PT10S']);
  });

  test(`${mode} keeps duration spans and metrics apart from stamps`, t => {
    const { tracker, list, metrics, activity, at } = start(t, chat, label);
    const [request] = list.children;
    activity.open = true;
    at(1250); tracker.phase('Prefilling'); tracker.phase('Prefilling');
    at(3000); tracker.update({ tokens: 1, reasoningDelta: 'Local thinking' });
    at(4250); t.mock.timers.tick(200);
    const phase = list.children[1];
    assert.equal(request.children[2].textContent, ' · 4.25s running');
    assert.equal(phase.children[2].textContent, ' · 3.00s running');
    assert.match(metrics.textContent, /4\.3 s elapsed.*First token 3\.0 s/);
    if (chat) assert.match(metrics.textContent, /Prefilling/);
    else assert.doesNotMatch(metrics.textContent, /Prefilling/);
    at(5000); tracker.finish('Done');
    assert.equal(request.children[2].textContent, ' · 5.00s');
    assert.equal(phase.children[2].textContent, ' · 3.75s');
    assert.match(metrics.textContent, /5\.0 s elapsed.*First token 3\.0 s/);
  });
}
