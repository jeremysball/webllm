import assert from 'node:assert/strict';
import { test } from 'node:test';

const response = (name, args) => ({ choices: [{ message: {
  tool_calls: [{ id: name, function: { name, arguments: JSON.stringify(args) } }],
} }] });

function context(overrides) {
  return { signal: new AbortController().signal, status() {}, tool() {}, ...overrides };
}

function project(name) {
  let text = `${name} source`;
  const handle = {
    async requestPermission() { return 'granted'; },
    async getFile() { return new Blob([text]); },
    async createWritable() {
      let pending;
      return { async write(value) { pending = value; }, async close() { text = new TextDecoder().decode(pending); } };
    },
  };
  return { name, async getFileHandle() { return handle; }, currentText: () => text };
}

test('manual and agent Linux use the current project, and pending work cannot cross a switch', async () => {
  const first = project('alpha');
  const second = project('beta');
  let picked = first;
  globalThis.window = Object.assign(new EventTarget(), { showDirectoryPicker: async () => picked });
  globalThis.document = { baseURI: 'https://example.test/' };
  globalThis.__LINUX_WORKER_URL__ = 'unused-worker.js';
  const workers = [];
  const commandStarted = Promise.withResolvers();
  globalThis.Worker = class {
    constructor() { workers.push(this); }
    postMessage({ type, project, command, before, after }) {
      if (type === 'start') {
        this.snapshot = project.currentText();
        queueMicrotask(() => this.onmessage({ data: { phase: 'ready' } }));
      } else if (type === 'refresh') {
        const exitCode = this.snapshot === before ? 0 : 3;
        if (exitCode === 0) this.snapshot = after;
        queueMicrotask(() => this.onmessage({ data: { type: 'result', result: { exitCode } } }));
      } else if (command === 'change guest file') {
        this.snapshot = 'guest-only text';
        queueMicrotask(() => this.onmessage({ data: { type: 'result', result: { exitCode: 0 } } }));
      } else if (command === 'suspend') {
        commandStarted.resolve();
      } else {
        queueMicrotask(() => this.onmessage({ data: { type: 'result', result: {
          output: this.snapshot, exitCode: 0,
        } } }));
      }
    }
    terminate() {}
  };
  const { agentTurn, openFolder, runShell } = await import('../public/agent.js');
  await openFolder();
  assert.equal(workers.length, 0, 'folder selection itself does not start a worker');
  assert.equal((await runShell('cat readme')).output, 'alpha source');
  const propose = async (before, after) => {
    let offer;
    const messages = [];
    await agentTurn({ async createChatCompletion() {
      return messages.length ? { choices: [{ message: {} }] } : response('propose_edit', { path: 'readme', before, after });
    } }, messages, context({ offerEdit(edit) { offer = edit; } }));
    return offer;
  };
  const accepted = await propose('alpha source', 'approved host text');
  const staleContents = await propose('alpha source', 'concurrent edit');
  await accepted.apply();
  assert.equal(first.currentText(), 'approved host text');
  assert.equal((await runShell('cat readme')).output, 'approved host text');
  assert.equal(workers.length, 1, 'refreshing a file keeps the active guest');
  await assert.rejects(staleContents.apply(), /file changed/i);
  const conflict = await propose('approved host text', 'new host text');
  await runShell('change guest file');
  assert.match(await conflict.apply(), /Linux file was changed/);
  assert.equal(first.currentText(), 'new host text');
  assert.equal((await runShell('cat readme')).output, 'guest-only text');
  const stale = await propose('new host text', 'stale edit');
  const engineResponse = Promise.withResolvers();
  const suspendedTurn = agentTurn({ createChatCompletion: () => engineResponse.promise }, [], context());
  const running = runShell('suspend');
  await commandStarted.promise;
  const commandRejected = assert.rejects(running, /selected project changed/);
  picked = second;
  await openFolder();
  await commandRejected;
  await assert.rejects(stale.apply(), /selected project changed/);
  assert.equal(first.currentText(), 'new host text');
  engineResponse.resolve(response('run_linux', { command: 'cat readme' }));
  await assert.rejects(suspendedTurn, /selected project changed/);

  const messages = [];
  let toolResult;
  await agentTurn({ async createChatCompletion() {
    return messages.length ? { choices: [{ message: {} }] } : response('run_linux', { command: 'cat readme' });
  } }, messages, context({ tool(name, result) { toolResult = { name, ...result }; } }));
  assert.deepEqual(toolResult, { name: 'run_linux', output: 'beta source', exitCode: 0 });
  assert.equal((await runShell('cat readme')).output, 'beta source');
});
