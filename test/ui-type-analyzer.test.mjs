import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('TS analyzer accepts typed code and rejects explicit, inferred, nested any and line width', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'webllm-type-fixture.'));
  t.after(() => rm(folder,{recursive:true,force:true}));
  const file = join(folder,'fixture.ts');
  async function check(source) {
    await writeFile(file,source);
    return spawnSync(process.execPath,['scripts/analyze-types.mjs',file],{encoding:'utf8'});
  }
  const good = await check([
    'export const parse = (value: unknown): string =>',
    '  typeof value === "string" ? value : "";',
  ].join('\n'));
  assert.equal(good.status,0,good.stderr);
  const explicit = await check('export const leak: any = true;\n');
  assert.equal(explicit.status,1);
  assert.match(explicit.stderr,/explicit any/);
  const implicit = await check('export const leak = JSON.parse("{}");\n');
  assert.equal(implicit.status,1);
  assert.match(implicit.stderr,/declaration resolves to any/);
  const nested = await check('export const leaks = [JSON.parse("{}")];\n');
  assert.equal(nested.status,1);
  assert.match(nested.stderr,/declaration resolves to any/);
  const fitting = await check('// ' + 'x'.repeat(77) + '\n');
  assert.equal(fitting.status,0,fitting.stderr);
  const extra = await check('// ' + 'x'.repeat(78) + '\n');
  assert.equal(extra.status,1);
  assert.match(extra.stderr,/:1:81 line exceeds 80 characters/);
  const many = await check('// short line\n'.repeat(81));
  assert.equal(many.status,0,many.stderr);
});


test('default analyzer checks imported and standalone roots', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'webllm-default-roots.'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = join(folder, 'public', 'components');
  const nested = join(root, 'nested');
  await mkdir(nested, { recursive: true });
  await writeFile(join(folder, 'tsconfig.json'), JSON.stringify({
    include: ['public/components/**/*.ts'],
  }));
  await writeFile(join(root, 'a-entry.ts'),
    "import './nested/loaded.js';\n");
  const bad = 'export const leak = JSON.parse("{}");\n'
    + '// ' + 'x'.repeat(78) + '\n';
  await writeFile(join(nested, 'loaded.ts'), bad);
  await writeFile(join(nested, 'standalone.ts'), bad);
  const script = fileURLToPath(
    new URL('../scripts/analyze-types.mjs', import.meta.url),
  );
  const analyze = () => spawnSync(process.execPath, [script], {
    cwd: folder, encoding: 'utf8',
  });

  const rejected = analyze();
  assert.equal(rejected.status, 1, rejected.stderr);
  for (const file of ['loaded', 'standalone']) {
    assert.ok(rejected.stderr.includes(file + '.ts:2:81 line exceeds'));
    const diagnostic = file + '.ts:1:14 declaration resolves to any';
    assert.ok(rejected.stderr.includes(diagnostic), rejected.stderr);
  }
  await writeFile(join(nested, 'loaded.ts'), 'export const value = 1;\n');
  await writeFile(join(nested, 'standalone.ts'), 'export const value = 2;\n');
  const accepted = analyze();
  assert.equal(accepted.status, 0, accepted.stderr);
});

test('explicit analyzer invocation rejects a missing root file', () => {
  const missing = spawnSync(process.execPath,
    ['scripts/analyze-types.mjs', 'test/nonexistent-root.ts'],
    {encoding: 'utf8'});
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /nonexistent-root\.ts/);
});
