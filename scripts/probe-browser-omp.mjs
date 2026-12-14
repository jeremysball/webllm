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
// Replace the CLI process so callers see the supervisor's actual exit status
// and Ctrl-C does not leave an extra launcher between the caller and probe.
process.execve('/usr/bin/env', [
  'env', 'python3', '-I', supervisor, process.execPath, ...process.argv.slice(2),
], process.env);
