import { readFileSync } from 'node:fs';
import { daemonClient, probeDaemon } from 'parity:native-shell-callers';

const worker = 'OMP shell execution requires the Run Bun browser worker';
const windows = 'Native Windows console is not available in browser OMP';
const jobs = 'Tracking shell jobs requires Linux mode';
const returned = value => ({ kind: 'return', value });
const failure = (kind, { name, code, message }) => ({ kind, name, code: code ?? null, message });
const expectedError = (kind, message) => ({ kind, name: 'Error', code: null, message });

async function outcome(run) {
  let value;
  try { value = run(); } catch (error) { return failure('throw', error); }
  try { return returned((await value) ?? null); } catch (error) { return failure('reject', error); }
}

export async function nativeShell(n) {
  const observed = {};
  async function check(id, expected, run) {
    const result = await outcome(run);
    if (JSON.stringify(result) !== JSON.stringify(expected)) {
      throw new Error(`${id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(result)}`);
    }
    observed[id] = result;
  }

  const file = 'shell-native-contract.txt';
  await check('executeShell', returned({ exitCode: 0, output: 'streamed\n', disk: 'live-vfs\n' }), async () => {
    let output = '';
    const result = await n.executeShell({ command: `echo live-vfs > ${file}; echo streamed` }, (error, chunk) => {
      if (error) throw error;
      output += chunk;
    });
    return { exitCode: result.exitCode, output, disk: readFileSync(file, 'utf8') };
  });
  await check('executeShellSnapshot', expectedError('reject', 'Host shell profiles and OS shell sessions are unavailable in the browser'),
    () => n.executeShell({ command: `echo ignored > ${file}`, snapshotPath: file }));
  await check('seccompTracking', returned(false), () => n.hasSeccompTracking());
  await check('shellBuiltins', returned([]), () => n.shellBuiltins());
  await check('shellReservedCommandNames', returned(true),
    () => ['echo', 'cd', 'if'].every(name => n.shellReservedCommandNames().includes(name)));

  const session = new n.Shell();
  await check('mountedTool', returned({ exitCode: 0, output: 'omp_fixture: -,label: café\n', cwdMatches: true }), async () => {
    let cwdMatches = false;
    let output = '';
    const result = await session.run({
      command: 'echo café | omp_fixture - label',
      commands: {
        names: ['omp_fixture'],
        async handler({ name, argv, cwd, stdin }) {
          cwdMatches = cwd === process.cwd();
          return { stdout: `${name}: ${argv.join(',')}: ${stdin}`, stderr: '', exitCode: 0 };
        },
      },
    }, (error, chunk) => {
      if (error) throw error;
      output += chunk;
    });
    return { exitCode: result.exitCode, output, cwdMatches };
  });
  const deadline = new n.ShellDeadline(0);
  deadline.pause();
  deadline.pause();
  deadline.resume();
  await check('deadlinePaused', returned(null), () => deadline.remainingMs());
  await check('deadlinePausedRun', returned({ exitCode: 0, disk: 'while-paused\n' }), async () => {
    const result = await session.run({ command: `echo while-paused > ${file}`, deadline });
    return { exitCode: result.exitCode, disk: readFileSync(file, 'utf8') };
  });
  deadline.resume();
  await check('deadlineExpiredRun', returned({ remaining: 0, timedOut: true, disk: 'while-paused\n' }), async () => {
    const result = await session.run({ command: `echo ignored > ${file}`, deadline });
    return { remaining: deadline.remainingMs(), timedOut: result.timedOut, disk: readFileSync(file, 'utf8') };
  });
  await check('observeJobs', expectedError('reject', 'Tracking shell jobs, pipes, or traces requires Linux mode'),
    () => session.run({ command: `echo ignored > ${file}`, observeJobs: true }));
  await check('onJobEvent', expectedError('throw', jobs), () => session.onJobEvent(() => {}));
  await check('jobQueries', returned({ exit: null, cancel: false, streams: null, count: 0 }), async () => ({
    exit: session.jobExit(1), cancel: session.cancelJob(1), streams: session.jobStreams(1),
    count: await session.liveBackgroundJobCount(),
  }));
  await check('releaseJob', expectedError('throw', jobs), () => session.releaseJob(1));
  await check('watchJobOutput', expectedError('throw', jobs), () => session.watchJobOutput(1, true));
  for (const name of ['enableConsoleVtInput', 'restoreConsoleInputMode', 'isolateThreadStartsFromConsole', 'startConsoleInputReader']) {
    await check(name, expectedError('throw', windows), () => n[name]());
  }
  // Neither symbol has a browser caller; assert availability without invoking an OS operation.
  for (const name of ['ConsoleInputReader', 'translateWindowsAltGrSequence']) {
    await check(name, returned('undefined'), () => typeof n[name]);
  }

  // This VFS file cannot be a daemon directory. Missing the guard would surface
  // a filesystem error instead of the browser capability error.
  const daemonDir = process.env.OMP_DAEMON_DIR;
  try {
    process.env.OMP_DAEMON_DIR = `${process.cwd()}/${file}`;
    await check('daemonClientUnavailable', {
      kind: 'reject', name: 'BrowserNativeUnavailableError', code: 'ERR_BROWSER_NATIVE_UNAVAILABLE',
      message: 'The shared OMP daemon is unavailable in browser OMP. Use Linux mode.',
    }, () => daemonClient('startup-only'));
    await check('probeDaemonUnavailable', returned(null), () => probeDaemon());
  } finally {
    if (daemonDir === undefined) delete process.env.OMP_DAEMON_DIR;
    else process.env.OMP_DAEMON_DIR = daemonDir;
  }

  const live = globalThis.ompNativeRunBunShell;
  if (!live) throw new Error('Native shell fixture requires the live Run Bun shell bridge');
  try {
    globalThis.ompNativeRunBunShell = undefined;
    await check('executeShellNoWorker', expectedError('reject', worker),
      () => n.executeShell({ command: `echo ignored > ${file}` }));
    await check('shellBuiltinsNoWorker', expectedError('throw', worker), () => n.shellBuiltins());
    await check('shellReservedCommandNamesNoWorker', expectedError('throw', worker), () => n.shellReservedCommandNames());
  } finally {
    globalThis.ompNativeRunBunShell = live;
  }
  await check('rejectedWrites', returned('while-paused\n'), () => readFileSync(file, 'utf8'));
  return observed;
}
