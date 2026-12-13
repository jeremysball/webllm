import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acquireGGUF, prepareGGUF,
} from '../public/components/prepare-gguf.ts';
import { PreparationRun } from '../public/components/model-preparation.ts';

const bytes = 1000;
const source = {
  url: 'https://models.test/k2.gguf', bytes, name: 'K2 Test',
};
const otherSource = {
  url: 'https://models.test/other.gguf', bytes, name: 'Other Test',
};
const realNavigator = globalThis.navigator;
const tick = () => new Promise(resolve => setImmediate(resolve));

function defer() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function installNavigator(t, value) {
  Object.defineProperty(globalThis, 'navigator', {
    value, configurable: true, enumerable: true,
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: realNavigator, configurable: true, enumerable: true,
    });
  });
}

function abortError(signal) {
  return signal?.reason ??
    new DOMException('This operation was aborted', 'AbortError');
}

// A faithful-enough Web Locks stand-in: one holder per name, FIFO queue,
// and a queued request whose signal aborts rejects without ever running
// its callback. An abort after the grant has no effect, as in browsers.
function fakeLocks() {
  const held = new Set();
  const queues = new Map();
  const requests = [];
  function pump(name) {
    if (held.has(name)) return;
    const queue = queues.get(name) ?? [];
    while (queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.signal?.aborted) {
        waiter.reject(abortError(waiter.signal));
        continue;
      }
      held.add(name);
      waiter.grant();
      return;
    }
  }
  return {
    requests,
    request(name, options, callback) {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      requests.push(name);
      const signal = options?.signal;
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(abortError(signal));
          return;
        }
        const waiter = {
          signal,
          reject,
          grant() {
            signal?.removeEventListener('abort', onAbort);
            Promise.resolve()
              .then(() => callback({ name }))
              .then(resolve, reject)
              .finally(() => { held.delete(name); pump(name); });
          },
        };
        function onAbort() {
          const queue = queues.get(name) ?? [];
          const index = queue.indexOf(waiter);
          if (index >= 0) queue.splice(index, 1);
          reject(abortError(signal));
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        if (!queues.has(name)) queues.set(name, []);
        queues.get(name).push(waiter);
        pump(name);
      });
    },
  };
}

// gatedUrl downloads block on world.gate; other URLs download at once.
// stored stands in for the wllama cache shared by every "tab" here: the
// tests drive concurrent calls against one manager the way two tabs
// drive two managers over the same OPFS entries.
function world(gatedUrl) {
  const calls = [];
  const stored = new Map();
  const gate = defer();
  const started = new Map();
  const startedFor = url => {
    if (!started.has(url)) started.set(url, defer());
    return started.get(url);
  };
  const modelFor = entry => ({
    url: entry.url,
    size: entry.size,
    mmprojUrl: undefined,
    draftUrl: undefined,
    loraUrls: [],
    files: [{}],
    validate: () => 'valid',
    remove: async () => {
      calls.push('remove');
      stored.delete(entry.url);
    },
  });
  return {
    calls,
    gate,
    startedFor,
    downloads: () => calls.filter(call => call === 'downloadModel').length,
    checks: () => calls.filter(call => call === 'getModels').length,
    manager: {
      getModels: async () => {
        calls.push('getModels');
        return [...stored.values()].map(modelFor);
      },
      downloadModel: async ({ url }) => {
        calls.push('downloadModel');
        startedFor(url).resolve();
        if (url === gatedUrl) await gate.promise;
        const entry = { url, size: bytes };
        stored.set(url, entry);
        return modelFor(entry);
      },
    },
  };
}

test('a second acquire waits, then sees the cache the first tab filled',
  async (t) => {
    const locks = fakeLocks();
    installNavigator(t, { locks });
    const w = world(source.url);
    const first = acquireGGUF(w.manager, source,
      new AbortController().signal, () => {});
    await w.startedFor(source.url).promise;
    const second = acquireGGUF(w.manager, source,
      new AbortController().signal, () => {});
    await tick();
    // The second call is queued on the lock before any cache lookup.
    assert.deepEqual(locks.requests, [
      `gguf-download:${source.url}`, `gguf-download:${source.url}`,
    ]);
    assert.equal(w.checks(), 1);
    assert.equal(w.downloads(), 1);
    w.gate.resolve();
    const [one, two] = await Promise.all([first, second]);
    assert.equal(one.size, bytes);
    assert.equal(two.size, bytes);
    assert.equal(w.checks(), 2);
    assert.equal(w.downloads(), 1);
  });

test('aborting while queued rejects promptly and never downloads',
  async (t) => {
    const locks = fakeLocks();
    installNavigator(t, { locks });
    const w = world(source.url);
    const first = acquireGGUF(w.manager, source,
      new AbortController().signal, () => {});
    await w.startedFor(source.url).promise;
    const waiting = new AbortController();
    const second = acquireGGUF(w.manager, source, waiting.signal, () => {});
    await tick();
    waiting.abort();
    // This reject settles before the gate opens, so the abort did not
    // wait for the lock holder to finish.
    await assert.rejects(second, { name: 'AbortError' });
    assert.equal(w.checks(), 1);
    w.gate.resolve();
    const model = await first;
    assert.equal(model.size, bytes);
    assert.equal(w.downloads(), 1);
    assert.equal(w.checks(), 1);
  });

test('without navigator.locks the acquire still downloads', async (t) => {
  installNavigator(t, {});
  const w = world(source.url);
  const first = acquireGGUF(w.manager, source,
    new AbortController().signal, () => {});
  const second = acquireGGUF(w.manager, source,
    new AbortController().signal, () => {});
  await w.startedFor(source.url).promise;
  await tick();
  // Unlocked fallback: the second call reaches its own download instead
  // of queueing, so both are in flight at once.
  assert.equal(w.downloads(), 2);
  w.gate.resolve();
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one.size, bytes);
  assert.equal(two.size, bytes);
});

test('different models do not block each other across tabs', async (t) => {
  const locks = fakeLocks();
  installNavigator(t, { locks });
  const w = world(source.url);
  const first = acquireGGUF(w.manager, source,
    new AbortController().signal, () => {});
  await w.startedFor(source.url).promise;
  const other = await acquireGGUF(w.manager, otherSource,
    new AbortController().signal, () => {});
  assert.equal(other.size, bytes);
  assert.equal(locks.requests[1], `gguf-download:${otherSource.url}`);
  w.gate.resolve();
  assert.equal((await first).size, bytes);
  assert.equal(w.downloads(), 2);
});

test('explicit prepare waits behind a chat acquire for the same model',
  async (t) => {
    const locks = fakeLocks();
    installNavigator(t, { locks });
    const w = world(source.url);
    const first = acquireGGUF(w.manager, source,
      new AbortController().signal, () => {});
    await w.startedFor(source.url).promise;
    const run = new PreparationRun({
      model: source.name, runtime: 'cpu', source: 'Hugging Face',
    }, 'Checking saved GGUF files');
    const preparing = prepareGGUF(w.manager, source.url,
      new AbortController().signal, run);
    await tick();
    assert.equal(w.checks(), 1);
    w.gate.resolve();
    await first;
    await preparing;
    assert.equal(w.checks(), 2);
    assert.equal(w.downloads(), 1);
    assert.equal(run.read(true).outcome, 'running');
  });
