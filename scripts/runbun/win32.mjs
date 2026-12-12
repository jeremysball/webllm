import { createHash } from 'node:crypto';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformRuntimeSource } from './transforms.mjs';

// Joyent/Node Win32 implementation prepared for browsers by path-browserify-win32.
// Keep the existing Run Bun POSIX path and VFS; only Windows path strings use this.
const base = 'https://raw.githubusercontent.com/dismantl/path-browserify-win32/1f9f6805be1bf0888e26107cba54f1dbd915b1a4/';
const files = {
  'index.js': '47e0ac75547b9bd163db2890dd5340beb9bb1e2fbb058680ad8d9159ae6ab89a',
  LICENSE: 'a22b9d5763f574e5db347c30acc0b33eaf4846767c03d2e27d012e864e79a824',
};

async function readPinned(name) {
  const response = await fetch(base + name, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw Error(`Pinned Win32 path ${name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== files[name]) throw Error(`Pinned Win32 path ${name}: wrong SHA-256 ${actual}`);
  return bytes.toString('utf8');
}

let planPromise;

async function planWin32Transforms() {
  const [source, license] = await Promise.all(Object.keys(files).map(readPinned));
  const spec = (id, selector, code, reason) => ({ id, file: 'path-browserify-win32/index.js', selector, code, reason });
  const body = transformRuntimeSource('path-browserify-win32/index.js', source, [
    spec('win32.resolve-vfs-cwd', 'else if (path === undefined || (path.slice(0, 2).toLowerCase() !== resolvedDevice.toLowerCase() && path.charCodeAt(2) === CHAR_BACKWARD_SLASH)) { path =',
      'else {\n        path = ompPathCwd();\n        if (path.slice(0, 2).toLowerCase() !== resolvedDevice.toLowerCase() && path.charCodeAt(2) === CHAR_BACKWARD_SLASH) path =',
      'The upstream browser variant defaults to root; preserve the worker VFS cwd in relative and drive-relative resolution, with no host drive access.'),
    spec('win32.esm-export', 'module.exports = posix;', 'return win32;',
      'Use only the Win32 side of the vendor module, not its POSIX resolver, and load it as an ESM dependency of the Run Bun worker.'),
  ]);
  return { body, license };
}

export async function validateWin32Transforms() {
  await (planPromise ??= planWin32Transforms());
  return ['path-browserify-win32/index.js'];
}

export async function stageWin32Path(workerNode, publicDir) {
  const { body, license } = await (planPromise ??= planWin32Transforms());
  writeFileSync(join(workerNode, 'omp-path-win32.mjs'),
    `export default function createWin32Path(ompPathCwd) {\n${body}\n}\n`);
  copyFileSync(new URL('./win32.d.mts', import.meta.url),
    join(workerNode, 'omp-path-win32.d.mts'));
  writeFileSync(join(publicDir, 'runbun-path-win32-license.txt'), license);
}
