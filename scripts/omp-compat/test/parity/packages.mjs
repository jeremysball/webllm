import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

export const exec = promisify(execFile);
const namespace = '@oh-my-pi';
const wrapper = 'pi-natives';
const leaf = 'pi-natives-linux-x64';

async function install(directory, name, version, integrity) {
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
    throw Error(`Gate B needs a pinned SHA-512 integrity for ${namespace}/${name}`);
  }
  const filename = `${name}-${version}.tgz`;
  const cache = process.env.OMP_NATIVE_TARBALL_DIR;
  const archive = cache ? resolve(cache, filename) : join(directory, filename);
  if (!cache) {
    const url = `https://registry.npmjs.org/${namespace}/${name}/-/${filename}`;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(45_000) });
    if (!response.ok || !response.body) throw Error(`npm ${response.status}: ${url}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive, { flags: 'wx' }));
  }
  const hash = createHash('sha512');
  for await (const bytes of createReadStream(archive)) hash.update(bytes);
  if (`sha512-${hash.digest('base64')}` !== integrity) {
    throw Error(`npm integrity mismatch for ${namespace}/${name}@${version}`);
  }
  const destination = join(directory, 'node_modules', namespace, name);
  await mkdir(destination, { recursive: true });
  await exec('tar', ['--extract', '--gzip', '--file', archive, '--directory', destination,
    '--strip-components=1', '--no-same-owner', '--no-same-permissions'], { timeout: 30_000 });
  const metadata = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8'));
  if (metadata.name !== `${namespace}/${name}` || metadata.version !== version) {
    throw Error(`npm package identity mismatch for ${namespace}/${name}@${version}`);
  }
  return { destination, metadata };
}

export async function installPinnedAddon(directory, pin) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw Error('Gate B requires a Linux x64 verifier for the pinned upstream addon');
  }
  const official = await install(directory, wrapper, pin.version, pin.native?.wrapper);
  if (official.metadata.optionalDependencies?.[`${namespace}/${leaf}`] !== pin.version) {
    throw Error(`npm wrapper does not pin ${namespace}/${leaf}@${pin.version}`);
  }
  await install(directory, leaf, pin.version, pin.native?.linuxX64);
  // The browser production plugin resolves the same published native wrappers
  // using their upstream source-tree path; native resolves the canonical npm path.
  const packages = join(directory, 'packages');
  await mkdir(packages, { recursive: true });
  await cp(official.destination, join(packages, 'natives'), { recursive: true });
}

export async function installPinnedCallers(directory, pin, sourceArchive) {
  const archive = sourceArchive ?? join(directory, 'source.tar.gz');
  if (!sourceArchive) {
    const url = `https://codeload.github.com/can1357/oh-my-pi/tar.gz/${pin.commit}`;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(45_000) });
    if (!response.ok || !response.body) throw Error(`OMP source ${response.status}: ${url}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive, { flags: 'wx' }));
  }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(archive)) hash.update(bytes);
  if (hash.digest('hex') !== pin.sha256) throw Error('Gate B upstream source archive SHA-256 mismatch');
  const entries = ['coding-agent/src', 'ai/src/registry/oauth/native-scheme-callback.ts',
    'ai/src/providers/antigravity-cli.ts', 'ai/src/providers/apple-foundation-models.ts',
    'mnemopi/src/core/mmr.ts', 'mnemopi/src/core/vector-index.ts', 'tui/src/driver/images/store.ts',
    'snapcompact/src/snapcompact.ts', 'utils/src/type-guards.ts',
    'utils/src/chalk.ts', 'utils/src/color.ts', 'utils/src/format.ts', 'utils/src/fs-error.ts'];
  await exec('tar', ['--extract', '--gzip', '--file', resolve(archive), '--directory', directory,
    '--strip-components=1', '--no-same-owner', '--no-same-permissions',
    ...entries.map(path => `oh-my-pi-${pin.commit}/packages/${path}`)], { timeout: 30_000 });
}
