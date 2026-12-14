import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const scripts = new URL('../scripts/', import.meta.url);
const entry = 'probe-browser-omp.mjs';
const worker = `
  import {spawn} from 'node:child_process';
  import {once} from 'node:events';
  import {mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
  import {join} from 'node:path';
  const {PROBE_SCRATCH, FIXTURE_MODE, WEBLLM_BROWSER_OMP_GGUF} = process.env;
  const profile = join(PROBE_SCRATCH, 'profile', 'OPFS');
  mkdirSync(profile, {recursive: true});
  writeFileSync(join(profile, 'cached.gguf'), 'model cache');
  symlinkSync(WEBLLM_BROWSER_OMP_GGUF, join(profile, 'external'));
  if (FIXTURE_MODE === 'escaped') {
    const child = spawn(process.execPath, ['-e', \`
      process.send('ready', () => process.disconnect());
      const timer = setInterval(() => {
        const fs = require('node:fs');
        if (fs.existsSync(process.argv[1])) {
          fs.writeFileSync(process.argv[1] + '.ack', 'still alive after supervisor exit');
          clearInterval(timer);
        }
      }, 30);
      setTimeout(() => process.exit(0), 8000).unref();
    \`, process.argv[3]], {detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
    await once(child, 'message');
    child.unref();
  }
  console.log(JSON.stringify({scratch: PROBE_SCRATCH, args: process.argv.slice(2)}));
  if (FIXTURE_MODE === 'failed') process.exitCode = 23;
`;

for (const [mode, status] of [['closed', 0], ['escaped', 1], ['failed', 23]]) {
  test(`probe ${mode}: cleanup follows the whole process tree`, {skip: process.platform !== 'linux'}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'omp-supervision-test-'));
    const release = join(root, 'release');
    t.after(async () => {
      await writeFile(release, 'exit');
      if (mode === 'escaped') {
        for (let i = 0; i < 40 && !existsSync(`${release}.ack`); i++) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      }
      await rm(root, {recursive: true, force: true});
    });
    const bin = join(root, 'scripts');
    const supplied = join(root, 'supplied');
    await mkdir(bin);
    await mkdir(supplied);
    const gguf = join(supplied, 'supplied.gguf');
    await writeFile(gguf, 'supplied model');
    for (const name of await readdir(scripts)) {
      if (name === entry || name === 'probe-browser-omp-supervisor.py') {
        await copyFile(new URL(name, scripts), join(bin, name));
      }
    }
    await writeFile(join(bin, 'probe-browser-omp-worker.mjs'), worker);
    const result = spawnSync(process.execPath, [join(bin, entry), supplied, release], {
      env: {...process.env, TMPDIR: root, PROBE_SCRATCH: supplied,
        WEBLLM_BROWSER_OMP_GGUF: gguf, FIXTURE_MODE: mode},
      encoding: 'utf8', timeout: 5_000,
    });
    assert.ifError(result.error);
    const {scratch, args} = JSON.parse(result.stdout);
    assert.deepEqual(args, [supplied, release]);
    assert.equal(await readFile(gguf, 'utf8'), 'supplied model');
    assert.equal(result.status, status, result.stderr);
    if (mode === 'escaped') {
      assert.match(result.stderr, /retained scratch.*descendants/);
      assert.equal(await readFile(join(scratch, 'profile', 'OPFS', 'cached.gguf'), 'utf8'), 'model cache');
      await writeFile(release, 'exit');
      for (let i = 0; i < 40 && !existsSync(`${release}.ack`); i++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(await readFile(`${release}.ack`, 'utf8'), 'still alive after supervisor exit');
    } else {
      assert.equal(existsSync(scratch), false, `populated profile retained at ${scratch}`);
    }
  });
}

test('launcher works without execve and stops when the output pipe is full',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const {spawn} = await import('node:child_process');
    const {once} = await import('node:events');
    const root = await mkdtemp(join(tmpdir(), 'omp-supervisor-output-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    for (const name of [entry, 'probe-browser-omp-supervisor.py']) {
      await copyFile(new URL(name, scripts), join(root, name));
    }
    await writeFile(join(root, 'legacy.cjs'), 'process.execve = undefined;');
    const script = join(root, 'probe-browser-omp-worker.mjs');
    await writeFile(script, 'console.log("ready");');
    const opts = {env: {...process.env, TMPDIR: root}};
    const legacy = spawnSync(process.execPath, ['-r', join(root, 'legacy.cjs'), join(root, entry)],
      {...opts, timeout: 5000, encoding: 'utf8'});
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.equal(legacy.stdout, 'ready\n');
    await writeFile(script, 'process.stdout.write(Buffer.alloc(4 * 1024 * 1024));');
    const child = spawn(process.execPath, [join(root, entry)], opts);
    const timer = setTimeout(() => child.kill(), 6500);
    try {
      const [code, signal] = await once(child, 'exit');
      assert.equal(signal, null);
      assert.equal(code, 1);
    } finally {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
    }
  });
