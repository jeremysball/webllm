import {spawn, execFileSync} from 'node:child_process';
import {cp, lstat, mkdir, open, readdir, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {stdio: 'inherit', ...options});
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(Object.assign(
        new Error(`${command} failed (${code ?? signal})`), {exitCode: code},
      ));
    });
  });
}

export function git(project, ...args) {
  return execFileSync('git', ['-C', project, ...args], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
}

export function trackedFiles(project) {
  const entries = git(project, 'ls-files', '-z', '--stage').split('\0');
  return entries.filter(Boolean).map(entry => {
    const [meta, path] = entry.split(/\t(.*)/s);
    if (!/^100(?:644|755) [0-9a-f]+ 0$/.test(meta) ||
        !path || path.split('/').some(p => !p || p === '.' || p === '..' ||
          p.toLowerCase() === '.git')) {
      throw new Error(`Unsafe candidate checkout entry: ${JSON.stringify(entry)}`);
    }
    return path;
  });
}

export async function stageCandidate(project, stage, paths) {
  for (const path of paths) {
    const destination = join(stage, path);
    await mkdir(dirname(destination), {recursive: true});
    const source = join(project, path);
    if (!(await lstat(source)).isFile()) {
      throw new Error(`Unsafe candidate file: ${path}`);
    }
    await cp(source, destination, {errorOnExist: true, force: false});
  }
}

export async function requireRegularTree(path) {
  const info = await lstat(path);
  if (info.isDirectory()) {
    for (const name of await readdir(path)) await requireRegularTree(join(path, name));
  } else if (!info.isFile() || info.nlink !== 1) {
    throw new Error(`Unsafe generated file: ${path}`);
  }
}

function sandbox(network, {remove = true} = {}) {
  return [...(remove ? ['--rm'] : []), '--network', network, '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '512',
    '--memory', '6g', '--cpus', '4', '--read-only', '--tmpfs',
    '/tmp:rw,exec,nosuid,nodev,size=8g,mode=1777', '--user',
    `${process.getuid()}:${process.getgid()}`, '--env', 'HOME=/tmp',
    '--env', 'CARGO_HOME=/tmp/cargo'];
}

function mount(path, target, writable = false) {
  if (/[,\r\n]/.test(path)) throw new Error('Invalid Docker mount source');
  return ['--mount', `type=bind,src=${path},dst=${target}` +
    (writable ? '' : ',readonly')];
}

export async function prepareCandidate({archive, build, image, policy, stage, runtimeSource}) {
  const recipe = await open(join(policy, 'Candidate.Dockerfile'), 'r');
  try {
    await run('docker', ['build', '-t', image, '-'], {
      stdio: [recipe.fd, 'inherit', 'inherit'],
    });
  } finally {
    await recipe.close();
  }
  await run('docker', ['run', ...sandbox('bridge'),
    ...mount(stage, '/project', true),
    ...mount(join(stage, 'onnx-export'), '/project/onnx-export'),
    ...mount(build, '/build', true),
    ...mount(archive, '/inputs/upstream.tar.gz'),
    ...mount(runtimeSource, '/inputs/runbun-source'),
    '--env', 'OMP_CLI_SOURCE_ARCHIVE=/inputs/upstream.tar.gz',
    '--env', 'RUNBUN_SOURCE_DIR=/inputs/runbun-source',
    '--env', 'BROWSER_OMP_WORKDIR=/build',
    image, 'sh', '-ec', [
      'npm ci --ignore-scripts',
      'node scripts/prepare-browser-omp.mjs',
      'npm run build',
    ].join('\n')]);
}

const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const words = args => args.map(shellQuote).join(' ');

export async function installSandboxedBun({archive, image, work, project, trusted}) {
  const bin = join(work, 'bin');
  await mkdir(bin);
  const build = join(trusted, 'scripts/omp-compat/test/parity/build-browser.mjs');
  const scratchPrefix = join(tmpdir(), 'omp-compat-parity-');
  const setup = words(['docker', 'run', ...sandbox('none'),
    ...mount(project, project), ...mount(trusted, trusted),
    ...mount(archive, archive), '--env', `OMP_CLI_SOURCE_ARCHIVE=${archive}`,
    '--env', 'LANG=C.UTF-8', '--env', 'LC_ALL=C.UTF-8']);
  await writeFile(join(bin, 'bun'), `#!/bin/sh
set -eu
case "$1" in
  ${shellQuote(build)}) scratch=$2; native=no ;;
  */fixtures/native-runner.mjs) scratch=\${1%/fixtures/native-runner.mjs}; native=yes ;;
  *) echo 'Unrecognized Gate B invocation' >&2; exit 1 ;;
esac
case "$scratch" in
  ${shellQuote(scratchPrefix)}*) ;;
  *) echo 'Unrecognized Gate B scratch path' >&2; exit 1 ;;
esac
if [ "$native" = yes ]; then
  [ "$PWD" = "$scratch/workspace" ] || exit 1
  exec ${setup} --mount "type=bind,src=$scratch,dst=$scratch,readonly" \\
    --mount "type=bind,src=$PWD,dst=$PWD" -w "$PWD" ${shellQuote(image)} bun "$@"
fi
exec ${setup} --mount "type=bind,src=$scratch,dst=$scratch,readonly" \\
  -w "$PWD" ${shellQuote(image)} bun "$@"
`, {flag: 'wx', mode: 0o700});
  return bin;
}

export async function stageBrowserFixture({image, work, project, trusted}) {
  const output = join(work, 'gate-c-fixture.js');
  const handle = await open(output, 'wx', 0o600);
  try {
    await run('docker', ['run', ...sandbox('none'),
      ...mount(project, '/candidate'), ...mount(trusted, '/policy'), '-w', '/policy',
      image, 'node', '--input-type=module', '-e', [
        'import {buildBrowserFixture} from "./scripts/omp-compat/browser-fixture.mjs";',
        'process.stdout.write(await buildBrowserFixture("/candidate"));',
      ].join('\n')], {stdio: ['ignore', handle.fd, 'inherit']});
  } finally {
    await handle.close();
  }
  return output;
}

const containerRelay = `
  const socket = require('node:net').connect(18774, '127.0.0.1');
  socket.on('error', () => process.exit(1));
  process.stdin.pipe(socket).pipe(process.stdout);
`;

export async function observeCandidate({image, stage, name}, observe) {
  // Only relay the HTTP connection over stdio. The service gets no routed NIC.
  await run('docker', ['run', '-d', '--name', name,
    ...sandbox('none', {remove: false}),
    ...mount(stage, '/project'), image, 'node', 'server.mjs']);
  const sockets = new Set();
  const relay = createServer(socket => {
    sockets.add(socket);
    const child = spawn('docker', ['exec', '-i', name, 'node', '-e', containerRelay], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    child.on('error', () => socket.destroy());
    child.stdin.on('error', () => socket.destroy());
    child.on('close', () => socket.end());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { sockets.delete(socket); child.kill(); });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  try {
    await new Promise((resolve, reject) => {
      relay.once('error', reject);
      relay.listen(0, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${relay.address().port}/wllama/`;
    for (let i = 0; ; i++) {
      try {
        const request = await fetch(url, {
          redirect: 'error', signal: AbortSignal.timeout(1000),
        });
        await request.body.cancel();
        if (!request.ok) throw new Error(`HTTP ${request.status}`);
        break;
      } catch (error) {
        if (i === 19) throw new Error('Candidate server not ready', {cause: error});
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    await observe(url);
  } finally {
    relay.close();
    for (const socket of sockets) socket.destroy();
    await run('docker', ['rm', '-f', name]);
  }
}
