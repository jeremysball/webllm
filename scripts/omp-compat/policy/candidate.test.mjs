import assert from 'node:assert/strict';
import {link, mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {requireRegularTree} from './candidate.mjs';
import {stageBuildInputs} from './assets.mjs';

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'omp-candidate-'));
  t.after(() => rm(directory, {force: true, recursive: true}));
  return directory;
}

test('candidate browser files cannot point to trusted host files', async t => {
  const root = await scratch(t);
  const runtime = join(root, 'runtime');
  const trusted = join(root, 'expected');
  await mkdir(runtime);
  await writeFile(trusted, 'trusted assertions');
  await writeFile(join(runtime, 'sw.js'), 'service worker');
  await requireRegularTree(runtime);
  await symlink(trusted, join(runtime, 'linked.js'));
  await assert.rejects(requireRegularTree(runtime), /Unsafe generated file/);
  await rm(join(runtime, 'linked.js'));
  await link(trusted, join(runtime, 'linked.js'));
  await assert.rejects(requireRegularTree(runtime), /Unsafe generated file/);
});

test('an LFS pointer cannot stand in for real build input bytes', async t => {
  const stage = await scratch(t);
  const policy = await scratch(t);
  await mkdir(join(stage, 'public/linux'), {recursive: true});
  await writeFile(join(stage, 'public/linux/seabios.bin'),
    'version https://git-lfs.github.com/spec/v1\n');
  await assert.rejects(stageBuildInputs(stage, policy), /Unmaterialized build input/);
});

test('the staged app requires the tracked INT4 layout even without packed weights', async t => {
  const stage = await scratch(t);
  const policy = await scratch(t);
  const fp16 = 'onnx-export/k2-horizon-0.9b-fp16';
  const int4 = 'onnx-export/k2-horizon-0.9b-int4';
  for (const directory of ['public/linux', fp16, int4]) {
    await mkdir(join(stage, directory), {recursive: true});
  }
  for (const path of [
    ...['seabios.bin', 'vgabios.bin', 'buildroot-bzimage68.bin'].map(name => `public/linux/${name}`),
    ...['model.onnx', 'tokenizer.json', 'tokenizer_config.json'].map(name => `${fp16}/${name}`),
  ]) await writeFile(join(stage, path), 'test fixture input');
  const layout = join(stage, int4, 'layout.json');
  await assert.rejects(stageBuildInputs(stage, policy),
    /Missing build input onnx-export\/k2-horizon-0\.9b-int4\/layout\.json/);
  await writeFile(layout, 'version https://git-lfs.github.com/spec/v1\n');
  await assert.rejects(stageBuildInputs(stage, policy),
    /Unmaterialized build input onnx-export\/k2-horizon-0\.9b-int4\/layout\.json/);
  await writeFile(layout, '{"test":"layout"}\n');
  await stageBuildInputs(stage, policy);
});
