import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';

function terminalLoader() {
  const dir = mkdtempSync(join(tmpdir(), 'terminal-loader-'));
  try {
    const output = join(dir, 'launch');
    execFileSync('x86_64-linux-gnu-gcc', [
      '-Os', '-s', '-Wall', '-Wextra', '-Werror', '-Wl,--build-id=none',
      '-o', output, fileURLToPath(new URL('terminal-loader.c', import.meta.url)),
    ]);
    return readFileSync(output).toString('base64');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

export function terminalDefines() {
  const worker = buildSync({
    entryPoints: ['public/components/terminal-vm-worker.ts'],
    bundle: true, minify: true, write: false, format: 'iife',
  });
  return {
    __TERMINAL_LOADER__: JSON.stringify(terminalLoader()),
    __TERMINAL_WORKER__: JSON.stringify(worker.outputFiles[0].text),
  };
}
