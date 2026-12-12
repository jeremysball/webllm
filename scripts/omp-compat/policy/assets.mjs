import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {lstat, mkdir, open, readFile, rename} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const required = new Set([
  'public/linux/seabios.bin',
  'public/linux/vgabios.bin',
  'public/linux/buildroot-bzimage68.bin',
  ...['model.onnx', 'tokenizer.json', 'tokenizer_config.json'].map(name =>
    `onnx-export/k2-horizon-0.9b-fp16/${name}`),
]);
// Imported by the app bundle even when the packed INT4 model is not served.
const trackedLayout = 'onnx-export/k2-horizon-0.9b-int4/layout.json';

async function stagePinned(stage, provisions) {
  const seen = new Set();
  for (const {path, url, sha256} of provisions) {
    const source = new URL(url);
    if (!required.has(path) || seen.has(path) || source.protocol !== 'https:' ||
        source.username || source.password || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`Invalid protected build input: ${path}`);
    }
    seen.add(path);
    const response = await fetch(source, {redirect: 'error',
      signal: AbortSignal.timeout(120_000)});
    if (!response.ok || !response.body) {
      throw new Error(`Pinned build input ${path}: HTTP ${response.status}`);
    }
    const target = join(stage, path);
    await mkdir(dirname(target), {recursive: true});
    const pending = `${target}.policy-download`;
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(bytes, _, done) { hash.update(bytes); done(null, bytes); },
    }), createWriteStream(pending, {flags: 'wx'}));
    if (hash.digest('hex') !== sha256) {
      throw new Error(`Pinned build input digest mismatch: ${path}`);
    }
    await rename(pending, target);
  }
}

export async function stageBuildInputs(stage, policy) {
  let config;
  try {
    const path = join(policy, 'build-inputs.json');
    if (!(await lstat(path)).isFile()) {
      throw new Error('build-inputs.json must be a protected regular file');
    }
    config = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (config !== undefined) {
    const {schemaVersion, assets} = JSON.parse(config);
    if (schemaVersion !== 1 || !Array.isArray(assets)) {
      throw new Error('Invalid protected build-inputs.json schema');
    }
    await stagePinned(stage, assets);
  }
  for (const path of [...required, trackedLayout]) {
    const target = join(stage, path);
    const info = await lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!info?.isFile() || !info.size) {
      throw new Error(`Missing build input ${path}; see policy DEPLOYMENT.md`);
    }
    const file = await open(target, 'r');
    try {
      const header = Buffer.alloc(42);
      await file.read(header);
      if (header.toString().startsWith('version https://git-lfs.github.com/spec/v1')) {
        throw new Error(`Unmaterialized build input ${path}; see policy DEPLOYMENT.md`);
      }
    } finally {
      await file.close();
    }
  }
}
