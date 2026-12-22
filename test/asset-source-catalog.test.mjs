import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  assetCatalog, assetSourcePreference, planAssetFetch,
  verifyAssetFile, verifyAssetResponse,
} from '../public/components/asset-source-catalog.ts';

const bytes = 'pinned test weights';
const pin = {
  path: 'weights/model.bin',
  bytes: Buffer.byteLength(bytes),
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
const artifact = {
  id: 'fixture@1', kind: 'model', version: '1', compatibility: 'fixture',
  files: [pin],
};
const mirror = assetSourcePreference('https://mirror.example/webllm');
const plan = planAssetFetch(artifact, pin.path, mirror);

function response(body, {url = plan.url, redirected = false, status = 200} = {}) {
  return Object.defineProperties(new Response(body, {status}), {
    url: {value: url}, redirected: {value: redirected},
  });
}

test('local evidence pins the terminal archive without claiming a release URL', async () => {
  const [archive] = assetCatalog;
  const [file] = archive.files;
  const descriptor = JSON.parse(await readFile(new URL(
    '../fixtures/runtime-descriptor.json', import.meta.url), 'utf8'));
  assert.equal(archive.kind, 'terminal-runtime');
  assert.equal(archive.version, descriptor.version);
  assert.equal(archive.compatibility, 'webllm-terminal-package');
  const evidence = await readFile(new URL('../fixtures/release-provenance.txt',
    import.meta.url), 'utf8');
  assert.equal(evidence.trim(),
    `archive: ${file.path}, length: ${file.bytes}, SHA256: ${file.sha256}`);
  assert.equal(Reflect.set(archive, 'id', 'different-release'), false);
  assert.equal(Reflect.set(file, 'bytes', 1), false);
  assert.equal(Reflect.set(archive.files, '0', pin), false);
  assert.equal(Reflect.set(assetCatalog, '0', artifact), false);
  assert.equal(planAssetFetch(archive, file.path, assetSourcePreference(null)),
    undefined);
});

test('changing transport retains the file pin and local import never fetches', async () => {
  const github = assetSourcePreference(null);
  assert.deepEqual(github, {kind: 'github'});
  const prefix = 'https://github.com/example/distribution/releases/download/v1/';
  const release = planAssetFetch(artifact, pin.path, github, {prefix});
  const request = new Request(release.url, release.init);
  assert.equal(request.url, prefix + pin.path);
  assert.equal(request.credentials, 'omit');
  assert.equal(request.redirect, 'error');
  assert.equal(request.referrerPolicy, 'no-referrer');
  assert.equal(plan.url, `https://mirror.example/webllm/${pin.path}`);
  assert.strictEqual(release.pin, plan.pin);
  const local = assetSourcePreference('import');
  assert.deepEqual(local, {kind: 'import'});
  assert.equal(planAssetFetch(artifact, pin.path, local, {prefix}), undefined);
  const file = new Blob([bytes]);
  assert.strictEqual(await verifyAssetFile(plan.pin, file), file);
});

test('GitHub plans use only an approved exact origin and directory', () => {
  const github = assetSourcePreference('github');
  const pagesHostname = 'webllm-example.github.io';
  for (const prefix of [
    'https://raw.githubusercontent.com/example/dist/revision/',
    `https://${pagesHostname}/distribution/`,
  ]) {
    const release = planAssetFetch(artifact, pin.path, github,
      {prefix, pagesHostname});
    assert.equal(release.url, prefix + pin.path);
    assert.strictEqual(release.pin, plan.pin);
  }
  for (const host of [
    'github.com.evil.example', 'sub.github.com', 'github.com:444',
    'raw.githubusercontent.com.evil.example', 'other.github.io',
    `${pagesHostname}.evil.example`, 'localhost', '127.0.0.1', '[::1]',
  ]) {
    const prefix = `https://${host}/distribution/`;
    for (const allowed of [undefined, pagesHostname, host]) {
      if (host === 'other.github.io' && allowed === host) continue;
      assert.equal(planAssetFetch(artifact, pin.path, github,
        {prefix, pagesHostname: allowed}), undefined, prefix);
    }
  }
  assert.equal(planAssetFetch(artifact, pin.path, github,
    {prefix: `https://${pagesHostname}/distribution/`}), undefined);
});

test('chunk pins are independent even when switching transports', async () => {
  const chunkBytes = bytes.replace('test', 'next');
  const chunk = {
    ...pin, path: 'weights/model.part2.bin',
    sha256: createHash('sha256').update(chunkBytes).digest('hex'),
  };
  const pack = {...artifact, files: [pin, chunk]};
  const github = assetSourcePreference('github');
  const release = planAssetFetch(pack, chunk.path, github,
    {prefix: 'https://raw.githubusercontent.com/example/dist/revision/'});
  assert.equal(release.url,
    'https://raw.githubusercontent.com/example/dist/revision/' + chunk.path);
  assert.strictEqual(release.pin, planAssetFetch(pack, chunk.path, mirror).pin);
  assert.equal(planAssetFetch(pack, 'weights/model.part3.bin', mirror), undefined);
  const verified = await verifyAssetResponse(release,
    response(chunkBytes, {url: release.url}));
  assert.equal(await verified.text(), chunkBytes);
  await assert.rejects(verifyAssetResponse(release,
    response(bytes, {url: release.url})), /SHA-256/);
});

test('only explicit HTTPS directories and pinned relative paths are usable', () => {
  for (const prefix of [
    'http://mirror.example/webllm/', '//mirror.example/webllm/',
    'https://user:pass@mirror.example/webllm/',
    'https://github.com@mirror.example/webllm/',
    'https://mirror.example/webllm/?', 'https://mirror.example/webllm/#',
    'https://mirror.example/webllm\\elsewhere/',
    'https://mirror.example/webllm/../elsewhere/',
    'https://mirror.example/webllm/%2e%2e/elsewhere/',
    'https://mirror.example/webllm%2felsewhere/',
  ]) {
    assert.equal(assetSourcePreference(prefix), undefined, prefix);
    assert.equal(planAssetFetch(artifact, pin.path, {kind: 'https', prefix}),
      undefined, prefix);
  }
  assert.equal(assetSourcePreference({kind: 'https', prefix: mirror.prefix}),
    undefined);
  assert.equal(planAssetFetch(artifact, 'unlisted.bin', mirror), undefined);
  for (const path of ['../outside.bin', '%2e%2e/outside.bin', '//elsewhere/a',
    'dir/./outside.bin', 'dir\\outside.bin', 'a?b', 'a#b']) {
    const unsafe = {...artifact, files: [{...pin, path}]};
    assert.equal(planAssetFetch(unsafe, path, mirror), undefined, path);
  }
  for (const badPin of [{...pin, sha256: ''}, {...pin, bytes: 1.5}]) {
    assert.equal(planAssetFetch({...artifact, files: [badPin]}, pin.path,
      mirror), undefined);
  }
});

test('even matching bytes are rejected for redirects or wrong response URLs', async () => {
  for (const options of [
    {redirected: true}, {url: ''}, {status: 206},
    {url: plan.url.replace('/webllm/', '/webllm-other/')},
    {url: plan.url.replace('mirror.example', 'mirror.example.evil.example')},
  ]) {
    const rejected = response(bytes, options);
    await assert.rejects(verifyAssetResponse(plan, rejected), /response/);
    assert.equal(rejected.bodyUsed, false);
  }
  const verified = await verifyAssetResponse(plan, response(bytes));
  assert.equal(await verified.text(), bytes);
});

test('correct origin cannot substitute wrong-sized or same-sized corrupt bytes', async () => {
  await assert.rejects(verifyAssetResponse(plan, response(bytes + '!')),
    /byte length/);
  const corrupt = bytes.replace('test', 'fake');
  await assert.rejects(verifyAssetResponse(plan, response(corrupt)), /SHA-256/);
  await assert.rejects(verifyAssetFile(pin, new Blob([corrupt])), /SHA-256/);
});
