import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChromium } from './test/parity/chromium.mjs';
import { compare } from './test/parity/contracts.mjs';
import { platformCjs } from './test/parity/platform-cjs.mjs';
import { platformHost } from './test/parity/platform-host.mjs';
import { exec, installPinnedAddon, installPinnedCallers } from './test/parity/packages.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const prefix = 'OMP_PARITY_OBSERVATIONS ';
const usage = 'Usage: node scripts/omp-compat/parity.mjs RUNBUN_DIR [OMP_VERSION] [--pin PIN_JSON] [--upstream SOURCE_ARCHIVE] [--json]';
const nativeAssets = [
  'terminal', 'tokenizer', 'edit', 'highlight', 'shell-approval',
].map(name => `omp/native/${name}.wasm`);
const shared = [
  'terminal', 'tokenizer', 'highlight', 'approval', 'editing', 'inspection',
  'search', 'search-mount', 'shell', 'filesystem', 'platform',
  'platform-fs-bun-write-destination',
  'native-algorithms', 'native-filesystem', 'native-globals', 'native-isolation', 'native-workspace',
];
const browserOnly = [
  'shell-contract', 'unsupported', 'platform-globals', 'platform-network', 'platform-os',
  'native-algorithms-unavailable', 'native-filesystem-limits', 'native-shell', 'native-unavailable',
  'native-globals-unavailable', 'native-isolation-unavailable', 'native-workspace-unavailable',
  ...['modes', 'bun-file', 'bun-write-unavailable', 'io', 'streams', 'link-degradation',
    'timestamps', 'sqlite', 'process', 'process-metadata', 'process-events', 'process-exit',
    'process-ipc', 'unavailable']
    .map(name => `platform-fs-${name}`),
];

async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function parseArgs(args) {
  const [runtime, ...rest] = args;
  if (!runtime || runtime.startsWith('--')) throw Error(usage);
  const options = { runtime: resolve(runtime), pin: join(here, 'upstream.json'),
    upstream: process.env.OMP_CLI_SOURCE_ARCHIVE };
  for (let i = 0; i < rest.length; i++) {
    const value = rest[i];
    if (value === '--json') continue;
    if (value === '--pin' && rest[i + 1] && !rest[i + 1].startsWith('--')) {
      options.pin = resolve(rest[++i]);
    } else if (value === '--upstream' && rest[i + 1] && !rest[i + 1].startsWith('--')) {
      options.upstream = resolve(rest[++i]);
    } else if (!options.version && !value.startsWith('--')) {
      options.version = value;
    } else throw Error(usage);
  }
  return options;
}

function observations(stdout, engine, marker = prefix) {
  const lines = stdout.split('\n').filter(line => line.startsWith(marker));
  if (lines.length !== 1) {
    throw Error(`${engine} did not emit exactly one observation record: ${stdout.slice(-2000)}`);
  }
  return JSON.parse(lines[0].slice(marker.length));
}

async function record(options, pin) {
  const cli = join(options.runtime, 'omp-cli');
  const [upstream, manifest] = await Promise.all([
    json(join(cli, 'upstream.json')), json(join(cli, 'manifest.json')),
  ]);
  for (const field of ['version', 'commit', 'sha256']) {
    if (upstream[field] !== pin[field]) throw Error(`Browser CLI pin mismatch for ${field}`);
  }
  for (const path of nativeAssets) {
    if (!manifest.files.includes(path)) throw Error(`Browser CLI manifest is missing ${path}`);
  }
  const scratch = await mkdtemp(join(tmpdir(), 'omp-compat-parity-'));
  try {
    const project = process.cwd();
    const cwd = join(scratch, 'workspace');
    const fixtures = join(scratch, 'fixtures');
    const home = join(scratch, 'home');
    await Promise.all([mkdir(cwd), mkdir(home), cp(join(here, 'parity'), fixtures, { recursive: true }),
      installPinnedAddon(scratch, pin), installPinnedCallers(scratch, pin, options.upstream)]);
    const env = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
    const execution = { cwd, env, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 };
    const [native, browser] = await Promise.allSettled([
      exec('bun', [join(fixtures, 'native-runner.mjs'), pin.version], execution)
        .then(({ stdout }) => ({
          addon: observations(stdout, 'Native addon'),
          cjs: observations(stdout, 'Native Bun CJS', 'PLATFORM_CJS '),
        })),
      exec('bun', [join(here, 'parity/build-browser.mjs'), scratch, project], execution)
        .then(result => runChromium(project, options.runtime, result.stdout, nativeAssets))
        .then(output => observations(output, 'Browser Run Bun')),
    ]);
    const failures = [native, browser].flatMap((result, index) => result.status === 'rejected' ?
      [`${index === 0 ? 'Native addon' : 'Browser Run Bun'}: ${result.reason.stack ?? result.reason}`] : []);
    if (failures.length) throw Error(failures.join('\n'));
    return [native.value, browser.value];
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function check(id, native, browser) {
  const compared = 'observed' in (browser ?? {}) &&
    (!native || 'observed' in native) ?
    (native ? compare(id, native.observed, browser.observed) : { equal: true }) : { equal: false };
  const status = compared.equal ? 'pass' : 'fail';
  return {
    id: `gate-b:${id}`, status, native, browser: browser ?? { failed: 'Browser fixture missing' },
    limitations: compared.limitations,
  };
}

async function browserCheck(id, probe) {
  try {
    return check(id, undefined, { observed: await probe() });
  } catch (error) {
    return check(id, undefined, { failed: error.stack ?? String(error) });
  }
}

function skipped(id, reason) {
  return { id: `gate-b:${id}`, status: 'skipped', browser: { failed: reason } };
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
  process.exit(0);
}
const report = { schemaVersion: 1, gate: 'B', ok: false, status: 'fail', checks: [] };
try {
  const options = parseArgs(args);
  const pin = await json(options.pin);
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(pin.version) ||
    !/^[a-f0-9]{40}$/.test(pin.commit) || !/^[a-f0-9]{64}$/.test(pin.sha256) ||
    (options.version && options.version !== pin.version)) throw Error('Invalid Gate B upstream pin');
  report.upstream = { version: pin.version, commit: pin.commit, native: pin.native };
  const [native, browser] = await record(options, pin);
  report.checks = [
    ...shared.map(id => check(id, native.addon[id] ?? { failed: 'Native fixture missing' }, browser[id])),
    ...browserOnly.map(id => check(id, undefined, browser[id])),
  ];
  const cjs = report.checks.every(row => row.status === 'pass') ?
    await browserCheck('platform-cjs', () => platformCjs(options.runtime, process.cwd(), native.cjs)) :
    skipped('platform-cjs', 'Run Bun fixture failures must be resolved before the CJS probes');
  report.checks.push(cjs, cjs.status === 'pass' ?
    await browserCheck('platform-host', () => platformHost(options.runtime, process.cwd())) :
    skipped('platform-host', 'Run Bun fixture and CJS failures must be resolved before the CLI probes'));
  report.ok = report.checks.every(row => row.status === 'pass');
  report.status = report.ok ? 'pass' : 'fail';
} catch (error) {
  report.error = error.stack ?? String(error);
}
if (args.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else if (report.error) {
  console.error(report.error);
} else {
  for (const check of report.checks) {
    console.log(`${check.status.toUpperCase()} ${check.id}`);
    if (check.status === 'fail') console.error(JSON.stringify(check, null, 2));
  }
}
process.exitCode = report.ok ? 0 : 1;
