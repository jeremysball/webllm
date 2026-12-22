import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir,
  writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const [output, ...extra] = process.argv.slice(2);
if (!output || extra.length) {
  throw new Error('Usage: node scripts/stage-github-int4.mjs NEW_PACKAGE_DIR');
}
const root = new URL('../', import.meta.url);
async function pin(name) {
  return JSON.parse(await readFile(new URL('public/' + name, root), 'utf8'));
}
const manifest = await pin('k2-packed-manifest.json');
const transport = await pin('k2-packed-transport.json');
const version = 'k2-horizon-09b-int4-v1';
const allowed = /^(model\.[a-z0-9_.]+\.weight(?:\.q4)?|tokenizer(_config)?\.json)$/;
const digestText = /^[a-f0-9]{64}$/;
if (manifest.schema !== 1 || manifest.version !== version ||
    manifest.files.length !== 257 || manifest.total !== 753487285 ||
    manifest.files.reduce((sum, file) => sum + file.bytes, 0) !==
      manifest.total || new Set(manifest.files.map(file => file.path)).size
        !== 257 || transport.schema !== 1 || transport.version !== version ||
    transport.split.length !== 1) {
  throw new Error('Unexpected INT4 package metadata.');
}
const [embed] = transport.split;
const dest = resolve(output);
try {
  await lstat(dest);
  throw new Error('Output directory already exists.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const tmp = await mkdtemp(join(dirname(dest), '.' + basename(dest) + '.'));
const content = join(tmp, version);
let promoted = false;

async function verifyCopy(src, file, start, original) {
  let bytes = 0;
  const digest = createHash('sha256');
  const verify = new Transform({
    transform(chunk, _, done) {
      bytes += chunk.length;
      if (bytes > file.bytes) return done(new Error('File exceeds pin.'));
      digest.update(chunk);
      original?.update(chunk);
      done(null, chunk);
    },
  });
  const slice = start === undefined ? {} :
    {start, end: start + file.bytes - 1};
  await pipeline(createReadStream(src, slice), verify,
    createWriteStream(join(content, file.path), {flags:'wx'}));
  if (bytes !== file.bytes || digest.digest('hex') !== file.sha256) {
    throw new Error('INT4 integrity check failed for ' + file.path);
  }
}

try {
  await mkdir(content);
  for (const file of manifest.files) {
    if (!allowed.test(file.path) || !digestText.test(file.sha256) ||
        !Number.isSafeInteger(file.bytes) || file.bytes < 1) {
      throw new Error('Unexpected packed model file.');
    }
    const src = new URL('onnx-export/k2-horizon-0.9b-int4/' + file.path, root);
    if ((await lstat(src)).size !== file.bytes) {
      throw new Error('Incorrect original size for ' + file.path);
    }
    if (file.path !== embed.path) {
      await verifyCopy(src, file);
      continue;
    }
    const original = createHash('sha256');
    let start = 0;
    if (embed.bytes !== file.bytes || embed.sha256 !== file.sha256 ||
        embed.parts.length !== 3) throw new Error('Invalid embedding pin.');
    for (const [i, part] of embed.parts.entries()) {
      if (part.path !== file.path + '.part-0' + (i + 1) ||
          !Number.isSafeInteger(part.bytes) || part.bytes < 1 ||
          part.bytes > 64 * 1024 * 1024 || !digestText.test(part.sha256)) {
        throw new Error('Invalid embedding part pin.');
      }
      await verifyCopy(src, part, start, original);
      start += part.bytes;
    }
    if (start !== file.bytes || original.digest('hex') !== file.sha256) {
      throw new Error('Invalid reconstructed embedding.');
    }
  }
  await writeFile(join(content, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(content, 'transport.json'),
    JSON.stringify(transport) + '\n');
  for (const name of ['LICENSE', 'NOTICE']) {
    await copyFile(new URL('packed-notices/' + name, root), join(content, name));
  }
  await mkdir(dest);
  try {
    await rename(tmp, dest);
    promoted = true;
  } catch (error) {
    await rmdir(dest).catch(() => {});
    throw error;
  }
  console.log('Verified and staged ' + manifest.files.length +
    ' INT4 assets (' + manifest.total + ' bytes) at ' + dest);
} finally {
  if (!promoted) await rm(tmp, {recursive:true, force:true});
}
