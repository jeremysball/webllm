import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

test('analyzer rejects any and long lines, not harmless type syntax', () => {
  const dir = mkdtempSync(join(tmpdir(), 'webllm-analyzer-'));
  try {
    const check = source => {
      const fixture = join(dir, 'fixture.ts');
      writeFileSync(fixture, source);
      const result = spawnSync(process.execPath,
        ['scripts/analyze-types.mjs', fixture], {encoding: 'utf8'});
      assert.ifError(result.error);
      return result;
    };

    const bad = check([
      'type Explicit = any;',
      'const inferred = JSON.parse("null");',
      'const nested = [JSON.parse("null")];',
      'JSON.parse("null");',
      ' '.repeat(81),
    ].join('\n'));
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /fixture\.ts:1:17 explicit any/);
    assert.match(bad.stderr, /fixture\.ts:2:7 declaration resolves to any/);
    assert.match(bad.stderr, /fixture\.ts:3:7 declaration resolves to any/);
    assert.match(bad.stderr, /fixture\.ts:4:1 expression resolves to any/);
    assert.match(bad.stderr, /fixture\.ts:5:81 line exceeds 80 characters/);

    const good = check([
      'interface Entry { name: "name" }',
      'type Key = Entry["name"];',
      'function guard(value: unknown): value is Entry { return !!value; }',
      'function requireValue(value: unknown): asserts value { void value; }',
      'const keys = ["name"] as const;',
      'const key: Key = keys[0];',
      ' '.repeat(80),
    ].join('\n'));
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stderr, '');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('full run inspects a root file first reached through an import', () => {
  const dir = mkdtempSync(join(tmpdir(), 'webllm-analyzer-roots-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
        allowImportingTsExtensions: true, lib: ['DOM', 'ES2022'],
        types: [], strict: true, noEmit: true,
      },
      include: ['*.ts'],
    }));
    writeFileSync(join(dir, 'a-main.ts'),
      "import {leak} from './z-fixture.ts';\nexport const main = leak;\n");
    writeFileSync(join(dir, 'z-fixture.ts'),
      'export const leak = JSON.parse("{}");\n');
    const analyzer = fileURLToPath(
      new URL('../scripts/analyze-types.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [analyzer],
      {cwd: dir, encoding: 'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr,
      /z-fixture\.ts:1:\d+ declaration resolves to any/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
