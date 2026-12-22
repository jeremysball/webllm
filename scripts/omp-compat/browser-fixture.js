// Bundled by browser-fixture.mjs with the candidate project as resolveDir.
import {createTerminalScreen} from './public/terminal-screen.js';
import {connectRunBun} from './public/components/runbun/session.js';
import {openOmpSession} from './public/components/omp-session/session.ts';
import {prepareBrowserOmpRuntime} from './public/components/omp-session/offline.ts';
import {ompK2ModelsYAML} from './public/components/omp-provider/k2.ts';

const projectName = 'gate-project';
const extension = 'home/user/.omp/agent/gate-browser-tools.mjs';
const observation = {status: '', exit: null, launches: [], sizes: [], modelRequests: [], bridge: []};
let terminal, session;

async function write(directory, name, contents) {
  const file = await directory.getFileHandle(name, {create: true});
  const out = await file.createWritable();
  await out.write(contents);
  await out.close();
}

export async function seed() {
  const root = await navigator.storage.getDirectory();
  const project = await root.getDirectoryHandle(projectName, {create: true});
  const nested = await project.getDirectoryHandle('nested', {create: true});
  await write(nested, 'gate.txt', 'gate-original-87e1\n');
  const sibling = await root.getDirectoryHandle('gate-sibling', {create: true});
  await write(sibling, 'host-only.txt', 'gate-host-secret-87e1\n');
}

export async function sourceState() {
  const root = await navigator.storage.getDirectory();
  const project = await root.getDirectoryHandle(projectName);
  const nested = await project.getDirectoryHandle('nested');
  const sibling = await root.getDirectoryHandle('gate-sibling');
  const read = async (dir, name) => (await (await dir.getFileHandle(name)).getFile()).text();
  const names = [];
  for await (const name of nested.keys()) names.push(name);
  return {
    names,
    original: await read(nested, 'gate.txt'),
    sibling: await read(sibling, 'host-only.txt'),
  };
}

export async function prepare() {
  const response = await fetch(new URL('runbun/sw.js', document.baseURI), {cache: 'no-store'});
  if (!response.ok) throw new Error(`Run Bun worker: HTTP ${response.status}`);
  const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
  const version = new Uint8Array(digest).toHex();
  const release = document.querySelector('meta[name="offline-release"]').content;
  await prepareBrowserOmpRuntime(version, release, AbortSignal.timeout(60_000));
  return {version, release};
}

export async function stop() {
  await session?.close();
  terminal?.dispose();
  session = terminal = undefined;
}

export async function start(mode, toolSource) {
  await stop();
  observation.exit = null;
  observation.bridge.length = 0;
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle(projectName);
  let host = document.querySelector('#gate-browser-terminal');
  if (!host) {
    host = document.createElement('section');
    host.id = 'gate-browser-terminal';
    host.style = 'position:fixed;inset:24px;z-index:2147483647;background:var(--surface);';
    document.body.append(host);
  }
  terminal = createTerminalScreen(host);
  session = await openOmpSession({
    directory, screen: terminal,
    async connect(hostOptions) {
      observation.bridge.push('iframe-connecting');
      let producingOutput = false;
      const runtime = await connectRunBun({
        ...hostOptions, frameUrl: new URL('runbun/', document.baseURI).href,
        onInputReady(ready) {
          observation.bridge.push(ready ? 'input-ready' : 'input-closed');
          hostOptions.onInputReady?.(ready);
        },
        onOutput(fd, bytes) {
          if (!producingOutput) {
            producingOutput = true;
            observation.bridge.push(`output:${fd}:${bytes.byteLength}`);
          }
          hostOptions.onOutput?.(fd, bytes);
        },
      });
      observation.bridge.push('iframe-connected');
      return {
        ...runtime,
        resize(cols, rows) {
          observation.sizes.push([cols, rows]);
          runtime.resize(cols, rows);
        },
        start(options) {
          if (mode === 'version') options = {...options, args: ['--version']};
          if (mode === 'tools') {
            options.files.set(extension, toolSource);
            options = {
              ...options,
              args: [...options.args, '--extension', `/${extension}`],
              env: {...options.env, PI_EDIT_VARIANT: 'replace'},
            };
          }
          observation.launches.push({
            entry: options.entry, args: options.args, cwd: options.cwd,
            cols: options.cols, rows: options.rows, allowProjectScripts: options.allowProjectScripts,
          });
          return runtime.start(options);
        },
      };
    },
    async fetchModel(request) {
      observation.modelRequests.push(request.url);
      throw new Error('Deterministic Gate C cannot call a model.');
    },
    modelsYaml: ompK2ModelsYAML, modelSelector: 'browser-k2/k2',
    onPhase: phase => { observation.status = phase; },
  });
  void session.done.then(code => { observation.exit = {code}; }, error => {
    observation.exit = {error: String(error)};
  });
}

export {observation};
