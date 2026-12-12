import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const publicDir = join(repo, 'public');
const output = join(publicDir, 'runbun');
const receipt = '.web-llm-browser-omp.json';
const toolchain = 'nightly-2026-11-08';

function command(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: repo, stdio: 'inherit', ...options });
  if (result.error) throw new Error(`Cannot run ${program}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${program} ${args.join(' ')} failed (${result.status ?? result.signal})`);
  return result.stdout?.toString().trim();
}

function capture(program, args) {
  return command(program, args, { stdio: ['ignore', 'pipe', 'inherit'] });
}

async function preflight() {
  for (const executable of ['git', 'curl', 'tar', 'npm', 'bash']) capture(executable, ['--version']);
  if (capture('bun', ['--version']) !== '1.4.5') throw new Error('Bun 1.4.5 is required');
  capture('rustup', ['run', toolchain, 'rustc', '--version']);
  capture('rustup', ['run', toolchain, 'cargo', '--version']);
  const targets = capture('rustup', ['target', 'list', '--toolchain', toolchain, '--installed']).split(/\s+/);
  for (const target of ['wasm32-unknown-unknown', 'wasm32-wasip1']) {
    if (!targets.includes(target)) throw new Error(`Install ${target} for ${toolchain} with rustup`);
  }
  const sdk = process.env.WASI_SDK_PATH;
  if (!sdk) throw new Error('Set WASI_SDK_PATH to WASI SDK 27.0');
  const version = (await readFile(join(sdk, 'VERSION'), 'utf8')).split(/\r?\n/, 1)[0].trim();
  if (version !== '27.0') throw new Error('WASI_SDK_PATH must point to WASI SDK 27.0');
  await access(join(sdk, 'bin/clang'), constants.X_OK);
  await access(join(sdk, 'bin/llvm-ar'), constants.X_OK);
  await access(join(sdk, 'bin/wasm-ld'), constants.X_OK);
  await access(join(sdk, 'share/wasi-sysroot'));
}

async function filesUnder(directory) {
  const files = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      const name = relative(directory, child).split(sep).join('/');
      if (name === receipt) continue;
      if (entry.isDirectory()) {
        files.push([name + '/', null]);
        await visit(child);
      }
      else if (entry.isFile()) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(child)) hash.update(chunk);
        files.push([name, hash.digest('hex')]);
      } else throw new Error(`Refusing to manage non-file asset: ${child}`);
    }
  }
  await visit(directory);
  return files.sort((a, b) => a[0].localeCompare(b[0], 'en'));
}

async function existingRelease() {
  let info;
  try { info = await lstat(output); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!info.isDirectory()) throw new Error(`Refusing to replace ${output}`);
  let saved;
  try {
    if (!(await lstat(join(output, receipt))).isFile()) throw new Error('not a file');
    saved = JSON.parse(await readFile(join(output, receipt), 'utf8'));
  }
  catch { throw new Error(`Refusing to replace unowned directory ${output}`); }
  if (saved.version !== 1 || !Array.isArray(saved.files) ||
      JSON.stringify(saved.files) !== JSON.stringify(await filesUnder(output))) {
    throw new Error(`Refusing to replace modified directory ${output}`);
  }
  return true;
}

async function requireFile(root, path) {
  const info = await lstat(join(root, path));
  if (!info.isFile() || !info.size) throw new Error(`Missing generated asset: ${path}`);
}

async function main() {
  if (process.argv.length !== 2) throw new Error('Usage: npm run prepare:browser-omp');
  await preflight();
  const hadPrevious = await existingRelease();
  const scratch = await mkdtemp(join(resolve(process.env.BROWSER_OMP_WORKDIR ?? tmpdir()), 'browser-omp-'));
  let publishing;
  try {
    const built = join(scratch, 'runtime');
    const temporary = join(scratch, 'tmp');
    const runtimeWork = join(scratch, 'runtime-build');
    await mkdir(temporary);
    await mkdir(runtimeWork);
    const env = { ...process.env, TMPDIR: temporary, CARGO_TARGET_DIR: join(scratch, 'cargo-target') };
    // These two pinned builders own all runtime, CLI and native build recipes.
    // Keep their temporary sources and dependency trees outside public/.
    command(process.execPath, [join(repo, 'scripts/runbun/prepare.mjs'), runtimeWork, built], { env });
    await rm(runtimeWork, { recursive: true, force: true });
    command('bun', [join(repo, 'scripts/omp-cli/build.mjs'), join(built, 'omp-cli')], { env });
    for (const path of ['index.html', 'sw.js', 'runbun-wasm-licenses.txt',
      'omp-globals-licenses.txt', 'omp-cli/manifest.json', 'omp-cli/LICENSE',
      'omp-cli/THIRD-PARTY-NOTICES.txt', 'omp-cli/omp/native/THIRD-PARTY-NOTICES.txt',
      ...['terminal', 'tokenizer', 'edit', 'highlight', 'shell-approval']
        .map(name => `omp-cli/omp/native/${name}.wasm`)]) await requireFile(built, path);
    const manifest = JSON.parse(await readFile(join(built, 'omp-cli/manifest.json'), 'utf8'));
    if (!Array.isArray(manifest.files) || typeof manifest.entry !== 'string' ||
        !manifest.files.includes(manifest.entry) ||
        !['terminal', 'tokenizer', 'edit', 'highlight', 'shell-approval']
          .every(name => manifest.files.includes(`omp/native/${name}.wasm`))) {
      throw new Error('OMP CLI manifest does not contain the entry and native modules');
    }
    if (!/^[A-Za-z0-9._/-]+$/.test(manifest.entry) || manifest.entry.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Invalid OMP CLI entry path');
    }
    await requireFile(join(built, 'omp-cli'), manifest.entry);
    await writeFile(join(built, receipt), JSON.stringify({ version: 1, files: await filesUnder(built) }) + '\n');
    publishing = await mkdtemp(join(publicDir, '.browser-omp-publish-'));
    const next = join(publishing, 'next');
    const previous = join(publishing, 'previous');
    await cp(built, next, { recursive: true, errorOnExist: true, force: false });
    if (await existingRelease() !== hadPrevious) throw new Error(`Destination changed while building: ${output}`);
    if (hadPrevious) await rename(output, previous);
    try { await rename(next, output); }
    catch (error) {
      if (hadPrevious) {
        try { await rename(previous, output); }
        catch (rollback) {
          const preserved = publishing;
          publishing = undefined;
          throw new Error(`Publish failed and previous release remains at ${previous}; preserve ${preserved}: ${rollback.message}`, { cause: error });
        }
      }
      throw error;
    }
    console.log(`Browser OMP prepared at ${output} (served at /wllama/runbun/)`);
  } finally {
    if (publishing) await rm(publishing, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
  }
}

await main();
