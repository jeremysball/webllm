import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareGGUF } from '../public/components/prepare-gguf.ts';
import { PreparationRun } from '../public/components/model-preparation.ts';
import {
  RuntimeDiagnostics, readableFailure,
} from '../public/components/runtime-diagnostics.ts';

const noSpace = 'No space available for this operation';
const validUrl = 'https://models.test/existing-Q8.gguf';
const newUrl = 'https://models.test/new-Q4.gguf';
const gib = 1024 ** 3;

// A byte store standing in for OPFS. Every operation is logged so a test can
// prove what the failure path did and did not do.
function opfs(log) {
  const files = new Map();
  return {
    files,
    handle(name) {
      return {
        write(bytes) {
          log.push(['write', name]);
          if (name.startsWith('new-')) throw new DOMException(noSpace,
            'QuotaExceededError');
          files.set(name, [...(files.get(name) ?? []), ...bytes]);
        },
        remove() { log.push(['remove', name]); files.delete(name); },
        truncate() { log.push(['truncate', name]); files.set(name, []); },
      };
    },
  };
}

function world(failure = () => new DOMException(noSpace,
  'QuotaExceededError')) {
  const log = [];
  const disk = opfs(log);
  disk.files.set('existing-Q8.gguf', [1, 2, 3, 4]);
  const chats = new Map([['chat-1', ['hello', 'world']]]);
  const projects = new Map([['proj/notes.md', 'keep me']]);
  const before = structuredClone({
    files: [...disk.files], chats: [...chats], projects: [...projects],
  });
  // The model is whatever the byte store holds, so wiping the store makes it
  // vanish and remove() really deletes. remove() is wllama's Model.remove.
  const present = () => (disk.files.get('existing-Q8.gguf') ?? []).length === 4;
  const existing = {
    url: validUrl, mmprojUrl: undefined, draftUrl: undefined, loraUrls: [],
    get size() { return present() ? 4 : -1; }, files: [{}],
    validate: () => present() ? 'valid' : 'invalid',
    async remove() {
      log.push(['remove', 'existing-Q8.gguf']);
      disk.files.delete('existing-Q8.gguf');
    },
  };
  const touched = new Set();
  const manager = {
    async getModels() {
      // Like wllama, an invalid model is not listed.
      return present() ? [existing] : [];
    },
    // Destructive entry points that real cleanup code could reach for.
    async clear() { log.push(['remove', 'all']); disk.files.clear(); },
    async deleteModel() {
      log.push(['remove', 'existing-Q8.gguf']);
      disk.files.delete('existing-Q8.gguf');
    },
    async downloadModel(_source, { progressCallback }) {
      const total = 2 * gib;
      progressCallback({ loaded: total / 2, total });
      progressCallback({ loaded: total, total });
      const handle = disk.handle('new-Q4.gguf');
      try { handle.write([9]); } catch (error) {
        throw failure(error);
      }
      throw new Error('unreachable');
    },
  };
  const watched = new Proxy(manager, { get(target, key) {
    touched.add(String(key));
    return Reflect.get(target, key);
  } });
  const after = () => structuredClone({
    files: [...disk.files], chats: [...chats], projects: [...projects],
  });
  return { watched, log, disk, before, after, touched, existing };
}

function newRun() {
  return new PreparationRun({ model: 'K2 Horizon 0.9B Q4', runtime: 'cpu',
    source: 'Hugging Face' }, 'Checking saved GGUF files');
}

async function failToSave(w, diagnostics) {
  const run = newRun();
  let thrown;
  try {
    await prepareGGUF(w.watched, newUrl, new AbortController().signal, run,
      diagnostics?.chat);
  } catch (error) { thrown = error; }
  return { thrown, run };
}

test('a disk-full write fails the new model and surfaces the error',
  async () => {
    const w = world();
    const { thrown } = await failToSave(w);
    assert.ok(thrown instanceof DOMException);
    assert.equal(thrown.message, noSpace);
    assert.match(readableFailure(thrown), /No space available/);
    assert.deepEqual(w.log, [['write', 'new-Q4.gguf']]);
  });

test('a disk-full write leaves the existing model, chats and projects alone',
  async () => {
    const w = world();
    await failToSave(w);
    // The attempted write happened, so the failure path really ran.
    assert.deepEqual(w.log, [['write', 'new-Q4.gguf']]);
    assert.deepEqual(w.after(), w.before);
    // Only the two read/download entry points were used: no delete, clear,
    // remove or cleanup method on the manager was even looked up.
    assert.deepEqual([...w.touched].sort(), ['downloadModel', 'getModels']);
    assert.ok(!w.log.some(([op]) => op === 'remove' || op === 'truncate'));
  });

test('after the failure the existing valid model is still a cache hit',
  async () => {
    const w = world();
    await failToSave(w);
    const run = newRun();
    let downloads = 0;
    const counting = new Proxy(w.watched, { get(target, key) {
      if (key === 'downloadModel') downloads += 1;
      return Reflect.get(target, key);
    } });
    await prepareGGUF(counting, validUrl, new AbortController().signal, run);
    assert.equal(downloads, 0);
    assert.equal(w.existing.validate(), 'valid');
    assert.equal(w.disk.files.get('existing-Q8.gguf').length, 4);
    assert.equal(run.read(true).outcome, 'running');
    assert.ok(!w.log.some(([op]) => op === 'remove'));
  });

test('the mock reflects storage: a wiped disk is not a cache hit',
  async () => {
    const w = world();
    w.disk.files.clear();
    let downloads = 0;
    const counting = new Proxy(w.watched, { get(target, key) {
      if (key === 'downloadModel') downloads += 1;
      return Reflect.get(target, key);
    } });
    await assert.rejects(prepareGGUF(counting, validUrl,
      new AbortController().signal, newRun()), /No space available/);
    assert.equal(downloads, 1);
  });

test('no model remove() is ever called on the failure path', async () => {
  const w = world();
  let removes = 0;
  const remove = w.existing.remove;
  w.existing.remove = async () => { removes += 1; return remove(); };
  await failToSave(w);
  const run = newRun();
  await prepareGGUF(w.watched, validUrl, new AbortController().signal, run);
  assert.equal(removes, 0);
  assert.equal(w.disk.files.get('existing-Q8.gguf').length, 4);
});

test('the plain-Error disk-full variant is handled the same way',
  async () => {
    const w = world(() => new Error(noSpace));
    const diagnostics = new RuntimeDiagnostics();
    const { thrown } = await failToSave(w, diagnostics);
    assert.equal(thrown.message, noSpace);
    assert.equal(diagnostics.snapshot().owners.chat.errorClass, 'NoSpace');
    assert.deepEqual(w.after(), w.before);
  });

test('diagnostics show the saving phase, class and expected bytes',
  async () => {
    const w = world();
    const diagnostics = new RuntimeDiagnostics();
    await failToSave(w, diagnostics);
    const view = diagnostics.snapshot().owners;
    assert.equal(view.chat.phase, 'failed');
    assert.equal(view.chat.failedDuring, 'saving');
    assert.equal(view.chat.errorClass, 'QuotaExceeded');
    assert.equal(view.chat.expectedBytes, 2 * gib);
    assert.equal(view.chat.loadedBytes, 2 * gib);
    assert.match(view.chat.explanation, /untouched/);
    assert.match(view.chat.explanation, /only a hint/);
    // OMP is a different owner and is not blamed.
    assert.equal(view.omp.errorClass, undefined);
    assert.equal(view.omp.phase, 'idle');
  });

test('diagnostics never include the model URL or the storage message',
  async () => {
    const w = world();
    const diagnostics = new RuntimeDiagnostics();
    await failToSave(w, diagnostics);
    const text = diagnostics.toText();
    assert.match(text, /QuotaExceeded/);
    assert.ok(!text.includes('models.test'));
    assert.ok(!text.includes('new-Q4'));
    assert.ok(!text.includes(noSpace));
  });

test('the stored message is shown to the person with guidance',
  async () => {
    const text = readableFailure(new DOMException(noSpace,
      'QuotaExceededError'));
    assert.match(text, /No space available for this operation/);
    assert.match(text, /untouched/);
    assert.match(text, /Free browser storage/);
  });
