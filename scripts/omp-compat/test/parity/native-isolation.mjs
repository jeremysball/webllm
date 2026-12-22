import * as fs from 'node:fs/promises';
import { join } from 'node:path';

function equal(label, actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  return actual;
}

const diagnostic = name => ({
  name: 'BrowserNativeUnavailableError',
  code: 'ERR_BROWSER_NATIVE_UNAVAILABLE',
  message: `${name} is unavailable in browser OMP. Use Linux mode.`,
});

async function expectFailure(name, invoke, kind) {
  let pending;
  try {
    pending = invoke();
  } catch (error) {
    return equal(name, { kind: 'throw', name: error.name, code: error.code, message: error.message },
      { kind, ...diagnostic(name) });
  }
  try {
    await pending;
  } catch (error) {
    return equal(name, { kind: 'reject', name: error.name, code: error.code, message: error.message },
      { kind, ...diagnostic(name) });
  }
  throw Error(`${name}: operation unexpectedly succeeded`);
}

function absent(n, name) {
  if (n[name] !== undefined) throw Error(`${name}: unsupported native export must not look callable`);
  return 'undefined';
}

export async function nativeIsolation(n) {
  const cases = [
    ['ISO_UNAVAILABLE: backend not installed', true],
    ['attempt failed: ISO_UNAVAILABLE: backend not installed', true],
    ['xISO_UNAVAILABLE: unrelated text', false],
    ['prefix\tISO_UNAVAILABLE: unrelated text', false],
    ['ISO_UNAVAILABLE', false],
    ['permission denied', false],
  ];
  return { isoIsUnavailableError: cases.map(([message, expected]) =>
    equal(message, n.isoIsUnavailableError(message), expected)) };
}

export async function nativeIsolationUnavailable(n) {
  const { requireNativeCapability } = await import('#omp-browser-native-capability');
  const c = await import('parity:native-isolation-callers');
  const root = await fs.mkdtemp(join(process.cwd(), 'native-isolation-'));
  try {
    const session = join(root, 'session.jsonl');
    const seed = '{"type":"session","id":"parity-isolation"}\n';
    await fs.writeFile(session, seed);
    const archiveScope = { cwd: root, limit: 1 };
    const retained = join(root, 'sandbox');
    await fs.mkdir(retained);
    const artifact = join(retained, 'retained.txt');
    await fs.writeFile(artifact, 'preserve after rejected teardown');
    const command = 'echo shell-canary > output.txt';
    const guarded = async (name, invoke, kind = 'reject') => ({
      binding: absent(n, name), outcome: await expectFailure(name, invoke, kind),
    });
    const unavailable = name => guarded(name, () => requireNativeCapability(n[name], name), 'throw');
    const loaded = requireNativeCapability(n.Shell, 'Shell');
    const result = await new loaded().run({ command, cwd: root });
    const canary = equal('untraced Run Bun command still ran', {
      exitCode: result.exitCode, file: await fs.readFile(join(root, 'output.txt'), 'utf8'),
    }, { exitCode: 0, file: 'shell-canary\n' });
    const runTrace = c.presentShellScript(command, {}, false);
    const shellViz = c.restoreShellVisualization({ script: command, units: [] });
    if (!(shellViz instanceof Promise)) throw Error('Archived shell visualization lost its Promise contract');
    equal('live shell shows plain command', typeof runTrace, 'undefined');
    equal('archive shell shows plain command', typeof await shellViz, 'undefined');
    const errors = [];
    const debug = new c.DebugTools({ showError: message => errors.push(message) });
    await debug.run('work');
    await debug.run('performance');
    const profileMessages = equal('debug reports actionable profiling unavailability', errors, [
      `Failed to open profile: ${diagnostic('getWorkProfile').message}`,
      `Failed to start profiler: ${diagnostic('getWorkProfile').message}`,
    ]);
    const observed = {
      RunTrace: { binding: absent(n, 'RunTrace'), presentation: 'plain command', canary },
      ShellVisualization: { binding: absent(n, 'ShellVisualization'), archived: 'plain command', canary },
      getWorkProfile: { ...await unavailable('getWorkProfile'), profileMessages },
      isoResolve: await guarded('isoResolve', () => c.ensureIsolation(root, 'parity')),
      // The same production preflight refuses to reach native materialization
      // when both prerequisites are absent. Verify the second dependency too.
      isoStart: await unavailable('isoStart'),
      isoStop: await guarded('isoStop', () => c.cleanupIsolation({ mergedDir: retained, backend: 0 })),
      // The daemon caller is additionally blocked by the full CLI platform-host check.
      processOutputFiles: await unavailable('processOutputFiles'),
      transcriptCalls: await guarded('transcriptCalls', () => c.archiveCalls({}, {}, archiveScope)),
      transcriptGrep: await guarded('transcriptGrep', () => c.archiveGrep('parity', {}, { sources: ['user'] }, archiveScope)),
      transcriptMessages: await guarded('transcriptMessages', () => c.readTranscript(session, { limit: 1 })),
      transcriptStats: await guarded('transcriptStats', () => c.archiveStats('tool', {}, {}, archiveScope)),
      // These are not called by pinned OMP; never replace them with callables
      // that report a fictional backend, probe status, or empty diff.
      isoBackend: { binding: absent(n, 'isoBackend') },
      isoDiff: { binding: absent(n, 'isoDiff') },
      isoProbe: { binding: absent(n, 'isoProbe') },
    };
    observed.isoStop.disk = equal('rejected teardown preserves sandbox artifact',
      await fs.readFile(artifact, 'utf8'), 'preserve after rejected teardown');
    observed.transcriptMessages.disk = equal('rejected archive operation leaves transcript unchanged',
      await fs.readFile(session, 'utf8'), seed);
    observed.isoResolve.files = equal('rejected isolation creates no worktree',
      (await fs.readdir(root)).sort(), ['output.txt', 'sandbox', 'session.jsonl']);
    return observed;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
