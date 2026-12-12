import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRuntimeTransforms } from './transforms.mjs';
import { archiveRunBunSource, materializeRunBunSource, runBunPin } from './source.mjs';
import { stageWin32Path } from './win32.mjs';

const { upstream, commit, release, archiveRoot, archiveHash } = runBunPin;
const base = '/wllama/runbun/';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = resolve(process.argv[2] ?? '/workspace');
const destination = resolve(process.argv[3] ?? join(repo, 'public/runbun'));
const work = mkdtempSync(join(root, 'runbun-build-'));
const source = join(work, 'source');
const app = join(source, 'apps/playground');
const stage = join(app, 'omp-runtime-public');
const dist = join(work, 'dist');
const env = { ...process.env, TMPDIR: join(work, 'tmp') };
delete env.HOSTING;
mkdirSync(env.TMPDIR);
process.stdout.write(`Run Bun scratch: ${work}\n`);

function run(command, args, cwd = work, capture = false) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Error(`${command} ${args.join(' ')} failed (${result.status})`);
  }
  return result.stdout?.trim() ?? '';
}

if (process.env.RUNBUN_SOURCE_DIR) {
  const archive = join(work, 'source.tar');
  archiveRunBunSource(resolve(process.env.RUNBUN_SOURCE_DIR), archive);
  mkdirSync(source);
  run('tar', ['-xf', archive, '-C', source]);
  unlinkSync(archive);
} else {
  materializeRunBunSource(source);
}
const patches = planRuntimeTransforms(source);
for (const [file, text] of patches) writeFileSync(join(source, file), text);

const localArchive = process.env.RUNBUN_RELEASE_ARCHIVE;
const archive = localArchive ? resolve(localArchive) : join(work, `${archiveRoot}.tar.gz`);
if (!localArchive) {
  run('curl', ['--fail', '--location', '--silent', '--show-error', '--output',
    archive, `${upstream.slice(0, -4)}/releases/download/${release}/${basename(archive)}`]);
}
const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (actual !== archiveHash) throw Error(`Wrong Run Bun release digest: ${actual}`);
mkdirSync(stage);
const wasmFiles = [
  'bun_semver_wasm', 'bun_compress_wasm', 'bun_transpile_wasm',
  'bun_bundle_wasm', 'bun_resolve_wasm', 'bun_fmt_wasm', 'bun_check_wasm',
  'tsrs_ls_wasm', 'git', 'bun_shell_wasm', 'bun_htmlrewriter_wasm',
  'bun_crypto_wasm',
].map(name => `${name}.wasm`);
run('tar', ['--warning=no-unknown-keyword', '-xzf', archive, ...[...wasmFiles, 'third-party-licenses.txt']
  .map(name => `${archiveRoot}/dist/${name}`)]);
for (const name of wasmFiles) cpSync(join(work, archiveRoot, 'dist', name), join(stage, name));
cpSync(join(work, archiveRoot, 'dist/third-party-licenses.txt'),
  join(stage, 'runbun-wasm-licenses.txt'));
cpSync(join(source, 'LICENSE.md'), join(stage, 'LICENSE.md'));
await stageWin32Path(join(app, 'src/worker/node'), stage);

const overlay = join(repo, 'scripts/runbun');
writeFileSync(join(app, 'index.html'), readFileSync(join(overlay, 'index.html')));
cpSync(join(overlay, 'frame.ts'), join(app, 'src/omp-frame.ts'));
cpSync(join(overlay, 'boot.ts'), join(app, 'src/worker/omp-boot.ts'));
cpSync(join(overlay, 'writable-web.ts'), join(app, 'src/worker/node/omp-writable-web.ts'));
cpSync(join(overlay, 'vite.config.mjs'), join(app, 'omp.vite.config.mjs'));
const glue = join(repo, 'public/components/runbun');
cpSync(join(glue, 'model.js'), join(app, 'src/omp-model.js'));
const globals = join(app, 'src/worker/omp-globals');
const globalsSource = join(repo, 'scripts/omp-globals');
cpSync(join(globalsSource, 'THIRD-PARTY-LICENSE.txt'),
  join(stage, 'omp-globals-licenses.txt'));
mkdirSync(globals);
for (const name of readdirSync(globalsSource)) {
  if (/\.ts$|^package(?:-lock)?\.json$/.test(name)) {
    cpSync(join(globalsSource, name), join(globals, name));
  }
}
run('npm', ['ci', '--ignore-scripts'], globals);
const shellSource = join(repo, 'scripts/omp-native/shell');
cpSync(join(shellSource, 'runbun.ts'), join(app, 'src/worker/omp-shell.ts'));
cpSync(join(shellSource, 'protocol.ts'), join(app, 'src/worker/omp-shell-protocol.ts'));

run('bun', ['install', '--frozen-lockfile', '--ignore-scripts',
  '--filter', 'bun-playground'], source);
run('node', ['node_modules/vite/bin/vite.js', 'build', '--config', 'omp.vite.config.mjs',
  '--base', base, '--outDir', dist], app);
if (!existsSync(join(dist, 'index.html')) || !existsSync(join(dist, 'sw.js'))) {
  throw Error('Run Bun build is missing its frame or service worker');
}
const host = join(work, 'hosting.json');
writeFileSync(host, JSON.stringify({ localRunner: false, landing: false }));
run('bun', ['hosting/configure.ts', dist, host, '--base', base], app);
mkdirSync(destination, { recursive: true });
// The CLI bundle is independently staged at omp-cli/; never replace it.
cpSync(dist, destination, { recursive: true });
process.stdout.write(`Run Bun ${commit} → ${destination}\n`);
