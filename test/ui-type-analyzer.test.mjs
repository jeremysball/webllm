import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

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
