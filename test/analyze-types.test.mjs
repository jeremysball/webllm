import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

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
