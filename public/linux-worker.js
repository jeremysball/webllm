import { downloadFiles } from './downloads.js';
import { stageProject, stageProjectEdit } from './project-snapshot.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const outputLimit = 10000;
// Power-of-two ring with room for the output tail *and* its trailing status line.
const bytes = new Uint8Array(16384);
const mask = bytes.length - 1;
const prompt = '~% ';
let promptIndex = 0;
let emulator;
let project;
let editNumber = 0;
// The bundled image's login shell mounts the host9p transport at /mnt.
const createFile = (path, data) => emulator.create_file(path, data);
let frame;
let cursor = 0;
let lineStart = 0;

function fail(error) {
  postMessage({ phase: 'error', message: error?.message || String(error) });
}

function sendFramed(script, done) {
  const marker = 'K2' + crypto.getRandomValues(new Uint32Array(4)).join('_');
  frame = { begin: marker + 'BEGIN', end: marker + 'END:', started: false, done };
  cursor = lineStart = 0;
  emulator.serial_send_bytes(0, encoder.encode(`printf '\\n%sBEGIN\\n' ${marker}; ${script}; printf '\\n%sEND:%d\\n' ${marker} "$?"\n`));
}

function lineStartsWith(text) {
  for (let i = 0; i < text.length; i++) {
    if (bytes[(lineStart + i) & mask] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function readOutput(end) {
  const length = Math.min(end, outputLimit);
  const from = (end - length) & mask;
  const first = bytes.subarray(from, from + length);
  if (first.length === length) return decoder.decode(first).trim();
  return (decoder.decode(first, { stream: true }) + decoder.decode(bytes.subarray(0, length - first.length))).trim();
}

function guestCommand(script) {
  return new Promise((resolve, reject) => {
    sendFramed(script, ({ output, exitCode }) => {
      if (exitCode === 0) resolve();
      else reject(new Error(output || 'Linux shell exited with status ' + exitCode + '.'));
    });
  });
}

async function prepareWorkspace() {
  try {
    await guestCommand('stty -echo');
    if (project) {
      postMessage({ phase: 'snapshot', message: 'Preparing the Linux project snapshot…' });
      await guestCommand('mkdir /tmp/project-stage');
      await stageProject(project, createFile, async () => {
        await guestCommand('sh /mnt/copy-project && rm -f /mnt/entry-* /mnt/copy-project');
        postMessage({ phase: 'snapshot-progress' });
      });
      // The tool never sees a partially copied project. If the guest fills up,
      // a failed batch stops this worker without publishing /tmp/workspace.
      await guestCommand('mv /tmp/project-stage /tmp/workspace && cd /tmp/workspace');
    } else {
      await guestCommand('mkdir -p /tmp/workspace && cd /tmp/workspace');
    }
    postMessage({ phase: 'ready', project: project?.name });
  } catch (error) {
    fail(new Error(project ? 'Could not mount the project snapshot: ' + error.message : error.message));
  }
}

async function refreshProject({ path, before, after }) {
  const id = 'edit-' + ++editNumber;
  try {
    await stageProjectEdit(path, before, after, id, createFile);
    const source = '/mnt/' + id;
    sendFramed('( sh ' + source + '-apply ' + source + '; status=$?; '
      + 'rm -f ' + source + '-before ' + source + '-after ' + source + '-apply; exit "$status" )',
    (result) => postMessage({ type: 'result', result }));
  } catch (error) {
    postMessage({ type: 'result', result: { exitCode: 2, output: error.message } });
  }
}

function receive(byte) {
  if (byte === 13) return;
  if (promptIndex < prompt.length) {
    promptIndex = byte === prompt.charCodeAt(promptIndex) ? promptIndex + 1 : Number(byte === prompt.charCodeAt(0));
    if (promptIndex === prompt.length) void prepareWorkspace();
    return;
  }
  if (!frame) return;
  if (byte !== 10) {
    bytes[cursor++ & mask] = byte;
    return;
  }
  const length = cursor - lineStart;
  if (!frame.started && length === frame.begin.length && lineStartsWith(frame.begin)) {
    frame.started = true;
    cursor = lineStart = 0;
    return;
  }
  const digits = length - frame.end.length;
  if (frame.started && digits >= 1 && digits <= 3 && lineStartsWith(frame.end)) {
    let code = 0;
    for (let i = cursor - digits; i < cursor; i++) {
      const digit = bytes[i & mask] - 48;
      if (digit < 0 || digit > 9) { code = -1; break; }
      code = 10 * code + digit;
    }
    if (code >= 0) {
      const { done } = frame;
      frame = undefined;
      // The newline immediately before the status line belongs to printf, not the command.
      done({ output: readOutput(lineStart - 1).replace(/\x1b\[[\d;]*m/g, ''), exitCode: code });
      return;
    }
  }
  bytes[cursor++ & mask] = byte;
  lineStart = cursor;
}

async function boot(baseURL, selectedProject) {
  project = selectedProject;
  const [{ V86 }, files] = await Promise.all([
    import(new URL('libv86.mjs', baseURL).href),
    downloadFiles(baseURL, __LINUX_FILES__, ({ loaded, total }) => postMessage({ phase: 'downloading', loaded, total })),
  ]);
  postMessage({ phase: 'booting' });
  emulator = new V86({
    wasm_fn: async (imports) => (await WebAssembly.instantiate(files.get('v86.wasm'), imports)).instance.exports,
    bios: { buffer: files.get('seabios.bin').buffer },
    vga_bios: { buffer: files.get('vgabios.bin').buffer },
    bzimage: { buffer: files.get('buildroot-bzimage68.bin').buffer },
    memory_size: 128 * 1024 * 1024,
    filesystem: {},
    cmdline: 'tsc=reliable mitigations=off random.trust_cpu=on',
    disable_keyboard: true,
    disable_mouse: true,
    disable_speaker: true,
    autostart: true,
  });
  emulator.add_listener('serial0-output-byte', receive);
}

// v86 initializes asynchronously inside its constructor; a rejected instantiation
// or device initialization is not returned to the caller of new V86().
self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  fail(event.reason);
});
self.onmessage = ({ data }) => {
  if (data.type === 'start') boot(data.baseURL, data.project).catch(fail);
  if (data.type === 'refresh') void refreshProject(data);
  if (data.type === 'run') {
    const quoted = "'" + data.command.replaceAll("'", "'\\''") + "'";
    sendFramed('( eval ' + quoted + ' )', (result) => postMessage({ type: 'result', result }));
  }
};
