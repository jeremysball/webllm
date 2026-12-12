import assert from 'node:assert/strict';
import {test} from 'node:test';
import {trackGeneration} from '../public/generation.js';

class Element {
  children = [];
  data = '';
  get textContent() {
    return this.data + this.children.map(child =>
      typeof child === 'string' ? child : child.textContent).join('');
  }
  set textContent(value) {
    this.children = [];
    this.data = value;
  }
  append(...items) { this.children.push(...items); }
  replaceChildren() { this.children = []; }
  get childElementCount() { return this.children.length; }
}

test('measured request and reported phase durations settle on cancellation',
  t => {
    const original = globalThis.document;
    globalThis.document = {createElement: () => new Element(),
      createTextNode: text => text};
    let now = 5_000;
    t.mock.method(performance, 'now', () => now);
    let heartbeat;
    let clears = 0;
    t.mock.method(globalThis, 'setInterval', fn => { heartbeat = fn; });
    t.mock.method(globalThis, 'clearInterval', () => { clears += 1; });
    const log = new Element();
    const activity = {querySelector: () => log};
    const m = new Element();
    const tracker = trackGeneration('K2', m, activity);
    activity.open = true;
    t.after(() => { globalThis.document = original; });

    now += 110;
    tracker.phase('Evaluating prompt');
    now += 210;
    heartbeat();
    assert.match(log.children[0].textContent, /^\+0\.00s.*0\.32s.*running/i);
    assert.match(log.textContent, /\+0\.11s.*Evaluating prompt.*0\.21s/);

    tracker.record('call', 'readFile');
    assert.match(log.children.at(-1).textContent,
      /^\+0\.32s.*Tool call.*readFile$/);
    now += 170;
    tracker.finish('Stopped.');
    assert.equal(clears, 1);
    assert.match(log.children[0].textContent, /0\.49s/);
    assert.doesNotMatch(log.children[0].textContent, /running/i);
    assert.match(log.textContent, /Evaluating prompt.*0\.38s/);
    assert.match(log.children.at(-1).textContent, /^\+0\.49s.*Stopped\./);
    const stopped = log.textContent;
    now += 1_000;
    heartbeat();
    assert.equal(log.textContent, stopped);
  });
