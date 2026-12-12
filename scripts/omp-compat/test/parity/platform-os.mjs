import { Buffer } from 'node:buffer';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import {
  arch, availableParallelism, constants, cpus, EOL, freemem, getPriority, homedir, hostname,
  networkInterfaces, platform, release, setPriority, tmpdir, totalmem, type, userInfo, version,
} from 'node:os';
import * as readline from 'node:readline';
import { createInterface, emitKeypressEvents } from 'node:readline';
import * as readlinePromises from 'node:readline/promises';
import { createInterface as createPromiseInterface } from 'node:readline/promises';
import { PassThrough } from 'node:stream';
import * as timers from 'node:timers/promises';
import { scheduler, setImmediate, setInterval, setTimeout } from 'node:timers/promises';
import * as tty from 'node:tty';
import { isatty, WriteStream } from 'node:tty';

const closedReadline = ['Error', 'ERR_USE_AFTER_CLOSE', null];
const invalidReadline = ['TypeError', 'ERR_INVALID_ARG_TYPE', null];
const abortedTimer = ['AbortError', 'ABORT_ERR', null];

function expect(label, actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  }
  return actual;
}

async function rejection(operation) {
  try {
    await operation();
  } catch (error) {
    return [error.name, error.code ?? null, error.cause ?? null];
  }
  throw Error('Expected the operation to fail');
}

async function within(label, promise) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = globalThis.setTimeout(() => reject(Error(`${label} did not finish`)), 1500);
    })]);
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

function withEnv(key, value, read) {
  const original = process.env[key];
  try {
    process.env[key] = value;
    return read();
  } finally {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
}

function guestOs() {
  const browserThreads = navigator.hardwareConcurrency;
  const cpuInfo = cpus();
  const placeholder = { model: '', speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } };
  const identity = { uid: 1000, gid: 1000, username: 'user', homedir: '/home/user', shell: null };
  const { SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGKILL } = constants.signals;
  return {
    'node:os#*': expect('OS namespace guest identity', [os.type(), os.arch(), os.release()], ['Linux', 'x64', '6.0.0']),
    'node:os#arch': expect('guest architecture', arch(), 'x64'),
    'node:os#availableParallelism': expect('browser worker count', availableParallelism(), browserThreads),
    'node:os#constants': expect('POSIX signals and low priority',
      { SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGKILL, low: constants.priority.PRIORITY_LOW },
      { SIGINT: 2, SIGTERM: 15, SIGHUP: 1, SIGQUIT: 3, SIGKILL: 9, low: 19 }),
    'node:os#cpus': expect('each reported CPU has placeholder telemetry',
      { count: cpuInfo.length, placeholders: cpuInfo.every(cpu => JSON.stringify(cpu) === JSON.stringify(placeholder)) },
      { count: browserThreads, placeholders: true }),
    'node:os#EOL': expect('guest line separator', ['first', 'second'].join(EOL), 'first\nsecond'),
    'node:os#freemem': expect('virtual free memory', freemem() / 1024 ** 3, 2),
    'node:os#homedir': expect('home directory ignores HOME override',
      withEnv('HOME', '/workspace/not-the-default-home', () => [process.env.HOME, homedir()]),
      ['/workspace/not-the-default-home', '/home/user']),
    'node:os#hostname': expect('guest hostname', hostname(), 'localhost'),
    'node:os#networkInterfaces': expect('no host interface or loopback enumeration', networkInterfaces(), {}),
    'node:os#platform': expect('guest platform', platform(), 'linux'),
    'node:os#release': expect('guest kernel release', release(), '6.0.0'),
    'node:os#setPriority': expect('priority does not change, even with invalid input',
      [getPriority(process.pid), typeof setPriority(process.pid, constants.priority.PRIORITY_LOW),
        getPriority(process.pid), typeof setPriority(process.pid, 25), getPriority(process.pid)],
      [0, 'undefined', 0, 'undefined', 0]),
    'node:os#tmpdir': expect('temp directory ignores TMPDIR override',
      withEnv('TMPDIR', '/workspace/not-the-default-temp', () => [process.env.TMPDIR, tmpdir()]),
      ['/workspace/not-the-default-temp', '/tmp']),
    'node:os#totalmem': expect('virtual total memory', totalmem() / 1024 ** 3, 4),
    'node:os#type': expect('guest operating system family', type(), 'Linux'),
    'node:os#userInfo': expect('guest user and ignored buffer encoding', [userInfo(), userInfo({ encoding: 'buffer' })],
      [identity, identity]),
    'node:os#version': expect('guest kernel version', version(), '#1 SMP'),
  };
}

async function withReadline(create, terminal, check) {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = '';
  output.columns = 80;
  output.on('data', bytes => { written += bytes.toString(); });
  const line = create({ input, output, terminal });
  try {
    return await check(line, input, () => written);
  } finally {
    line.close();
    input.destroy();
    output.destroy();
  }
}

function callbackQuestion(line, prompt) {
  return new Promise(resolve => line.question(prompt, resolve));
}

function abortQuestion(line) {
  const controller = new AbortController();
  let status = 'pending';
  line.question('cancel? ', { signal: controller.signal }).then(
    () => { status = 'resolved'; },
    error => { status = error.code ?? error.name; },
  );
  controller.abort();
  return () => status;
}

async function guestReadline() {
  const lines = await withReadline(readline.createInterface, false, async (line, input) => {
    const received = [];
    const closed = new Promise(resolve => line.once('close', resolve));
    line.on('line', text => received.push(text));
    input.write('alpha\r');
    input.end('\nbeta');
    await within('readline stream completion', closed);
    return received;
  });
  const callback = await withReadline(createInterface, true, async (line, input, written) => {
    const ctrl = new AbortController();
    let cancelledAnswer = null;
    line.question('cancel? ', { signal: ctrl.signal }, answer => { cancelledAnswer = answer; });
    ctrl.abort();
    const pending = callbackQuestion(line, 'confirm? ');
    input.write('caféX\x7f\r');
    const answer = await within('callback terminal question', pending);
    line.close();
    return {
      answer, cancelledAnswer, renderedPrompt: written().includes('confirm? '),
      closed: await rejection(() => line.question('closed? ', () => {})),
    };
  });
  const promise = await withReadline(createPromiseInterface, true, async (line, input, written) => {
    const abortStatus = abortQuestion(line);
    const pending = line.question('command> ');
    input.write('echo café\r');
    const answer = await within('promise terminal question', pending);
    line.close();
    const closed = await rejection(() => line.question('closed? '));
    return { answer, renderedPrompt: written().includes('command> '), aborted: abortStatus(), closed };
  });
  const promiseNamespace = await withReadline(readlinePromises.createInterface, false, async (line, input, written) => {
    const abortStatus = abortQuestion(line);
    const pending = line.question('continue? ');
    input.write('yes\n');
    const answer = await within('readline promise namespace question', pending);
    return {
      answer, prompt: written(), aborted: abortStatus(),
      invalidInput: await rejection(() => readlinePromises.createInterface()),
    };
  });
  const input = new PassThrough();
  const keys = [];
  try {
    emitKeypressEvents(input);
    input.on('keypress', (text, { name, ctrl, sequence }) => keys.push([text ?? null, name ?? null, ctrl, sequence]));
    const utf8 = Buffer.from('é');
    input.write(utf8.subarray(0, 1));
    input.write(utf8.subarray(1));
    input.write('\x1b[A');
    input.write('\x1b');
    input.write('[A');
    input.write('\x03');
  } finally {
    input.destroy();
  }
  return {
    'node:readline/promises#*': expect('promise namespace question after cancellation', promiseNamespace,
      { answer: 'yes', prompt: 'cancel? continue? ', aborted: 'pending', invalidInput: invalidReadline }),
    'node:readline/promises#createInterface': expect('promise terminal input and abort settling', promise,
      { answer: 'echo café', renderedPrompt: true, aborted: 'pending', closed: closedReadline }),
    'node:readline#*': expect('callback namespace CRLF stream line events', lines, ['alpha', 'beta']),
    'node:readline#createInterface': expect('callback terminal editing, abort, and close', callback,
      { answer: 'café', cancelledAnswer: null, renderedPrompt: true, closed: closedReadline }),
    'node:readline#emitKeypressEvents': expect('UTF-8, complete and fragmented arrows, and Ctrl-C', keys, [
      ['é', null, false, 'é'], [null, 'up', false, '\x1b[A'], [null, 'escape', false, '\x1b'],
      ['[', null, false, '['], ['A', 'a', false, 'A'], ['\x03', 'c', true, '\x03'],
    ]),
  };
}

async function readTimer(start, abortAfterStart = false) {
  const ctrl = new AbortController();
  if (!abortAfterStart) ctrl.abort('fixture cancellation');
  const pending = start(ctrl.signal);
  if (abortAfterStart) queueMicrotask(() => ctrl.abort('fixture cancellation'));
  return within('timer cancellation', rejection(() => pending));
}

async function orderedTimer(start) {
  const order = [];
  const pending = start().then(value => { order.push('timer'); return value; });
  queueMicrotask(() => order.push('microtask'));
  return [await within('scheduled timer', pending) ?? null, order];
}

async function guestTimers() {
  const wait = signal => scheduler.wait(10, { signal });
  const interval = setInterval(1, 'tick', { ref: false });
  let ticks;
  try {
    ticks = [await within('first interval tick', interval.next()), await within('second interval tick', interval.next())];
  } finally {
    await interval.return();
  }
  ticks.push(await within('closed interval', interval.next()));
  return {
    'node:timers/promises#*': expect('timer namespace scheduling and cancellation', [
      await orderedTimer(() => timers.setTimeout(1, 'namespace')), await readTimer(signal => timers.scheduler.wait(10, { signal })),
    ], [['namespace', ['microtask', 'timer']], abortedTimer]),
    'node:timers/promises#scheduler': expect('scheduler wait, yield, and in-flight cancellation', [
      await orderedTimer(() => scheduler.wait(1)), await orderedTimer(() => scheduler.yield()), await readTimer(wait, true),
    ], [[null, ['microtask', 'timer']], [null, ['microtask', 'timer']], abortedTimer]),
    'node:timers/promises#setImmediate': expect('immediate value and pre-abort', [
      await orderedTimer(() => setImmediate('immediate')), await readTimer(signal => setImmediate('never', { signal })),
    ], [['immediate', ['microtask', 'timer']], abortedTimer]),
    'node:timers/promises#setInterval': expect('interval iteration, return, and in-flight cancellation', [
      ticks, await readTimer(signal => setInterval(10, 'never', { signal }).next(), true),
    ], [[{ value: 'tick', done: false }, { value: 'tick', done: false }, { done: true }], abortedTimer]),
    'node:timers/promises#setTimeout': expect('timeout value and in-flight cancellation', [
      await orderedTimer(() => setTimeout(1, 'timeout')), await readTimer(signal => setTimeout(10, 'never', { signal }), true),
    ], [['timeout', ['microtask', 'timer']], abortedTimer]),
  };
}

async function guestTty() {
  const root = mkdtempSync('/tmp/platform-tty-');
  try {
    const file = `${root}/stream`;
    writeFileSync(file, 'original bytes');
    const fd = openSync(file, 'r+');
    try {
      const stream = new WriteStream(fd);
      return {
        'node:tty#*': expect('TTY namespace virtual descriptor and metadata',
          [tty.isatty(1), tty.isatty(fd), new tty.WriteStream(fd).fd], [true, false, 1]),
        'node:tty#isatty': expect('standard streams and real nonterminal descriptor',
          [0, 1, 2, fd, -1, '1'].map(descriptor => isatty(descriptor)), [true, true, true, false, false, false]),
        'node:tty#WriteStream': expect('private descriptor is ignored and output operations fail', {
          fd: stream.fd, isTTY: stream.isTTY, window: stream.getWindowSize(),
          write: await rejection(() => stream.write('replacement')),
          refresh: await rejection(() => stream._refreshSize()), file: readFileSync(file, 'utf8'),
        }, { fd: 1, isTTY: true, window: [process.stdout.columns, process.stdout.rows],
          write: ['TypeError', null, null], refresh: ['TypeError', null, null], file: 'original bytes' }),
      };
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function platformOs() {
  return { ...guestOs(), ...await guestReadline(), ...await guestTimers(), ...await guestTty() };
}
