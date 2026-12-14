// Serve the built app, then run:
// WEBLLM_BROWSER_OMP_URL=<app URL> node scripts/probe-browser-omp.mjs
// WEBLLM_BROWSER_OMP_GGUF supplies the pinned GGUF instead of downloading it.
// CHROMIUM_PATH overrides Playwright's Chromium executable.
// OMP_CI_CHROMIUM_SANDBOX=1 requires the trusted loopback relay and local GGUF.
// WEBLLM_BROWSER_OMP_PROFILE=cpu-read checks stock startup and a small real tool turn.
import {fileURLToPath} from 'node:url';

if (process.platform !== 'linux') {
  throw new Error('Browser OMP probe requires Linux for verified profile cleanup');
}
const supervisor = fileURLToPath(new URL('./probe-browser-omp-supervisor.py', import.meta.url));
const args = ['python3', '-I', supervisor, process.execPath, ...process.argv.slice(2)];
if (typeof process.execve === 'function') {
  process.execve('/usr/bin/env', ['env', ...args], process.env);
} else {
  // Node 22.13 and 22.14 predate process.execve.
  const {spawn} = await import('node:child_process');
  const {once} = await import('node:events');
  const child = spawn(args[0], args.slice(1), {stdio: 'inherit'});
  const signals = ['SIGINT', 'SIGTERM'];
  const handlers = signals.map(signal => () => child.kill(signal));
  signals.forEach((signal, i) => process.on(signal, handlers[i]));
  try {
    const [code] = await once(child, 'exit');
    process.exitCode = code ?? 1;
  } finally {
    signals.forEach((signal, i) => process.off(signal, handlers[i]));
  }
}
