import { VFS, norm } from '@runbun/vfs';
import { BASE } from './base';
import { bunInstall } from './install';
import { setVfsOwner } from './moduleServer';
import { Runner } from './runner';
import { loadSemver } from './semver';
import { registerWorker } from './swRegister';

const encoder = new TextEncoder();

async function takeScope(): Promise<void> {
  if (!isSecureContext || !crossOriginIsolated) {
    throw Error('Run Bun needs a secure, cross-origin isolated page');
  }
  if (!navigator.serviceWorker) throw Error('Run Bun needs service workers');
  const memory64 = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0,
    5, 3, 1, 4, 0);
  if (!WebAssembly.validate(memory64)) {
    throw Error('Run Bun needs WebAssembly Memory64');
  }
  const sw = navigator.serviceWorker;
  const registration = await sw.getRegistration(BASE);
  let controller = sw.controller;
  if (registration?.active && new URL(registration.scope).pathname === BASE &&
      new URL(registration.active.scriptURL).pathname === `${BASE}sw.js`) {
    if (!controller || new URL(controller.scriptURL).pathname !== `${BASE}sw.js`) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Prepared Run Bun worker did not take control')), 3000);
        sw.addEventListener('controllerchange', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      controller = sw.controller;
    }
  } else {
    controller = await registerWorker(BASE);
  }
  if (controller && new URL(controller.scriptURL).pathname === `${BASE}sw.js`) {
    const { port1, port2 } = new MessageChannel();
    const owner = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        port1.close();
        reject(Error('Run Bun service worker did not answer'));
      }, 3000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        resolve(data);
      };
      controller.postMessage({ type: 'whoami' }, [port2]);
    });
    setVfsOwner(owner);
    return;
  }
  throw Error('Run Bun needs its own active service worker; reload normally');
}

async function connect(port: MessagePort): Promise<void> {
  const send = (type: string, value: unknown, transfer: Transferable[] = []) =>
    port.postMessage({ type, value }, transfer);
  await takeScope();
  const vfs = new VFS();
  let running = false;
  let starting = false;
  const write = (fd: 1 | 2, bytes: Uint8Array) =>
    send('output', { fd, bytes }, [bytes.buffer]);
  const runner = new Runner(vfs, (level, line, partial) => {
    const fd = level === 'error' || level === 'warn' ? 2 : 1;
    write(fd, encoder.encode(partial ? line : `${line}\n`));
  });
  runner.onOmpOutput = write;
  runner.onOmpFetch = (request, reply) => {
    port.postMessage({ type: 'model', request, reply }, [reply]);
  };
  runner.onStdinRaw = on => send('raw', on);
  runner.onStdinWait = on => send('input', on);
  runner.onExit = code => {
    running = false;
    send('exit', code);
  };
  vfs.onChange(({ path }) => {
    if (running) send('file', { path, data: vfs.data(path) ?? null });
  });

  port.onmessage = async ({ data }) => {
    const { type, id, value } = data;
    if (type === 'stdin') {
      runner.stdin(value);
      return;
    }
    if (type === 'resize') {
      runner.resize(value.cols, value.rows);
      return;
    }
    try {
      let result;
      if (type === 'stop') {
        await runner.stop();
        running = false;
      } else if (type === 'install' || type === 'start') {
        if (starting || running) throw Error('Run Bun session is already busy');
        starting = true;
        try {
          if (value.files) {
            vfs.clear();
            for (const [path, bytes] of value.files) vfs.write(path, bytes);
            for (const dir of value.dirs ?? []) vfs.mkdir(dir);
          }
          if (type === 'install') {
            if (value.allowRegistryConfig !== true && [...vfs.files.keys()].some(
              path => path === '.npmrc' || path.endsWith('/.npmrc'))) {
              throw Error('Using project registry configuration needs approval');
            }
            const semver = await loadSemver();
            await bunInstall(vfs, semver, (level, text) => {
              write(level === 'error' || level === 'warn' ? 2 : 1,
                encoder.encode(`${text}\n`));
            }, { ignoreScripts: true });
            result = new Map(vfs.files);
          } else {
            const { entry, args = [], cwd = '/', env = {}, cols, rows } = value;
            if (entry !== norm(entry) || !vfs.files.has(entry)) {
              throw Error(`Run Bun entry is not a staged VFS file: ${entry}`);
            }
            if (!cwd.startsWith('/') || !vfs.isDir(cwd)) {
              throw Error(`Run Bun working directory does not exist: ${cwd}`);
            }
            runner.ompBoot = {
              cwd,
              env,
              projectScripts: value.allowProjectScripts === true,
            };
            if (cols && rows) runner.resize(cols, rows);
            running = true;
            try {
              await runner.start(entry, undefined, args);
              if (runner.startTimedOut) throw Error('Run Bun start timed out');
              const exitCode = runner.exitCode ?? null;
              if (running && exitCode !== null) runner.onExit(exitCode);
              result = { exitCode };
            } catch (error) {
              await runner.stop();
              running = false;
              throw error;
            }
          }
        } finally {
          starting = false;
        }
      } else return;
      send('reply', { id, result });
    } catch (error) {
      send('reply', { id, error: String(error) });
    }
  };
  send('ready', null);
}

window.addEventListener('message', function accept(event) {
  if (event.source !== parent || event.origin !== location.origin ||
      event.data?.type !== 'web-llm-runbun' || !event.ports[0]) return;
  window.removeEventListener('message', accept);
  const port = event.ports[0];
  void connect(port).catch(error => {
    port.postMessage({ type: 'failure', value: String(error) });
    port.close();
  });
});
