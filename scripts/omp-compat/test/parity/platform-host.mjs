import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChromium } from './chromium.mjs';

const defaultProject = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

// Supply a real executable, not a nonexistent path or a fake interpreter.
async function nativeExecutable() {
  for (const path of ['/usr/bin/true', '/bin/true']) {
    try { return await readFile(path); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw Error('Platform parity requires a real /usr/bin/true or /bin/true executable');
}

export async function platformHost(runtimeRoot, project = defaultProject) {
  const runtime = resolve(runtimeRoot);
  const binary = (await nativeExecutable()).toString('base64');
  const fixture = `
import { chmodSync, writeFileSync } from 'node:fs';
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { deserialize, serialize } from 'node:v8';
writeFileSync('/workspace/native-true', Buffer.from(${JSON.stringify(binary)}, 'base64'));
chmodSync('/workspace/native-true', 0o755);
function moduleFailure(name) {
  try { import.meta.require(name); return { loaded: true }; }
  catch (error) { return { loaded: false, code: error.code, message: error.message }; }
}
async function spawn(command) {
  try {
    const child = Bun.spawn(command);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    return { stdout, stderr, exitCode };
  } catch (error) { return { code: error.code, message: error.message }; }
}
function spawnSync(command) {
  try {
    const child = Bun.spawnSync(command);
    return { stdout: new TextDecoder().decode(child.stdout), stderr: new TextDecoder().decode(child.stderr), exitCode: child.exitCode };
  } catch (error) { return { code: error.code, message: error.message }; }
}
async function nodeChild(command) {
  try {
    const child = nodeSpawn(command[0], command.slice(1));
    let stdout = '';
    const exit = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    child.stdout?.on('data', chunk => { stdout += chunk; });
    const exitCode = await exit;
    return { stdout, exitCode };
  } catch (error) { return { code: error.code, message: error.message }; }
}
function nodeChildSync(command) {
  const child = nodeSpawnSync(command[0], command.slice(1), { encoding: 'utf8' });
  return child.error
    ? { code: child.error.code, message: child.error.message }
    : { stdout: child.stdout, exitCode: child.status };
}
console.log('PLATFORM_HOST ' + JSON.stringify({
  ffi: moduleFailure('bun:ffi'), jsc: moduleFailure('bun:jsc'),
  clone: deserialize(serialize({ value: 'browser-clone', count: 3 })),
  ipc: { send: typeof process.send, channel: typeof process.channel, connected: typeof process.connected },
  asyncPositive: await spawn(['echo', 'platform-positive']),
  asyncNative: await spawn(['/workspace/native-true']),
  syncPositive: spawnSync(['echo', 'platform-positive']),
  syncNative: spawnSync(['/workspace/native-true']),
  nodePositive: await nodeChild(['echo', 'platform-positive']),
  nodeNative: await nodeChild(['/workspace/native-true']),
  nodeSyncPositive: nodeChildSync(['echo', 'platform-positive']),
  nodeSyncNative: nodeChildSync(['/workspace/native-true']),
}));`;
  const stdout = await runChromium(project, runtime, fixture, []);
  const line = stdout.split('\n').find(value => value.startsWith('PLATFORM_HOST '));
  assert.ok(line, 'Browser guest did not produce platform observations');
  const actual = JSON.parse(line.slice('PLATFORM_HOST '.length));
  for (const name of ['ffi', 'jsc']) {
    assert.equal(actual[name].loaded, false, `${name} unexpectedly loaded`);
    assert.equal(actual[name].code, 'MODULE_NOT_FOUND');
    assert.ok(actual[name].message.includes(`Cannot find module 'bun:${name}'`), actual[name].message);
  }
  assert.deepEqual(actual.clone, { value: 'browser-clone', count: 3 });
  assert.deepEqual(actual.ipc, { send: 'undefined', channel: 'undefined', connected: 'undefined' });
  const positive = { stdout: 'platform-positive\n', stderr: '', exitCode: 0 };
  for (const mode of ['async', 'sync']) {
    assert.deepEqual(actual[`${mode}Positive`], positive, `${mode} browser command failed`);
    assert.equal(actual[`${mode}Native`].code, 'ENOTSUP');
    assert.equal(actual[`${mode}Native`].message,
      '/workspace/native-true: only JavaScript and TypeScript files can be executed here');
  }
  for (const mode of ['node', 'nodeSync']) {
    assert.deepEqual(actual[`${mode}Positive`], { stdout: 'platform-positive\n', exitCode: 0 });
    assert.equal(actual[`${mode}Native`].code, 'ENOTSUP');
    assert.equal(actual[`${mode}Native`].message,
      '/workspace/native-true: only JavaScript and TypeScript files can be executed here');
  }
  const results = {
    'platform:ffi-unavailable': { code: actual.ffi.code, module: 'bun:ffi' },
    'platform:jsc-unavailable': { code: actual.jsc.code, module: 'bun:jsc' },
    'platform:jsc-clone': actual.clone,
    'platform:ipc-unavailable': actual.ipc,
    'platform:native-exec-unavailable': {
      async: actual.asyncNative, sync: actual.syncNative,
      positiveAsync: actual.asyncPositive, positiveSync: actual.syncPositive,
      nodeAsync: actual.nodeNative, nodeSync: actual.nodeSyncNative,
      nodePositive: actual.nodePositive, nodeSyncPositive: actual.nodeSyncPositive,
    },
  };
  const shellUnavailable = 'The standalone OMP shell requires Linux mode; use the browser OMP Bash tool for project commands.';
  const canary = 'must-not-run';
  const commands = [
    { name: 'stream', args: ['stream'], message: 'omp stream requires Linux mode.' },
    { name: 'ps', args: ['ps'], message: 'omp ps requires Linux mode.' },
    { name: 'daemon', args: ['__omp_worker_daemon'], message: 'The OMP daemon requires Linux mode.' },
    { name: 'browser-relay-native-host', args: ['browser-relay', 'native-host'],
      message: 'Chromium native messaging host is unavailable in browser OMP. Use Linux mode.' },
    { name: 'browser-relay-install', args: ['browser-relay', 'install'],
      message: 'Chromium desktop extension installation is unavailable in browser OMP. Use Linux mode.' },
    ...['bash', 'sh', 'zsh'].map(name => ({
      name, args: [name, '-c', `echo ${canary}`], message: shellUnavailable,
    })),
  ];
  const cli = await runChromium(project, runtime, null, [], {
    cliCommands: commands.map(({ args }) => args),
  });
  for (const [index, { name, message }] of commands.entries()) {
    const { code, stdout: out, stderr } = cli[index];
    const text = out + stderr;
    assert.equal(code, 1, `${name}: ${text}`);
    assert.ok(text.includes(message), `${name}: ${text}`);
    assert.ok(!out.split(/\r?\n/).includes(canary), `${name} executed its guest payload: ${text}`);
    results[`platform:${name}-unavailable`] = { exitCode: code, message, stdout: out, stderr };
  }
  return results;
}
