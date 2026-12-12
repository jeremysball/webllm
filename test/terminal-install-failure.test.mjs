import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './helpers/load-ts.mjs';
import {
  RuntimeDiagnostics, installStages,
} from '../public/components/runtime-diagnostics.ts';

const { InstallStageError, describeFailure, inStage } =
  await loadTs('terminal-install-failure.ts');

const label = 'Download or install failed';

function hostile() {
  const getter = {
    get message() { throw new Error('getter boom'); },
    get name() { throw new Error('getter boom'); },
  };
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return [
    new Error(''), new DOMException('', 'UnknownError'),
    undefined, null, '', '   ', 0, false, {}, [], Symbol('s'), 42n,
    getter, proxy, new Error('   '),
    new DOMException('', 'QuotaExceededError'),
    Object.create(null),
  ];
}

test('every kind of thrown value gives a non-blank, labelled message', () => {
  for (const thrown of hostile()) {
    const report = describeFailure(label, thrown);
    // Positive trigger: the label and a real sentence follow the colon.
    assert.match(report.text, /^Download or install failed: \S.*\S/u,
      String(typeof thrown));
    assert.ok(report.text.length > label.length + 3);
  }
});

test('a plain string and an Error keep their own wording', () => {
  assert.match(describeFailure(label, 'disk exploded').text, /disk exploded/);
  assert.match(describeFailure(label, new Error('HTTP 503')).text,
    /HTTP 503/);
});

test('a stage error names its stage and class on screen and in the report',
  async () => {
    const failure = await inStage('commit', () => {
      throw new DOMException('', 'QuotaExceededError');
    }).catch(error => error);
    assert.ok(failure instanceof InstallStageError);
    assert.equal(failure.stage, 'commit');
    assert.equal(failure.errorClass, 'QuotaExceeded');
    const report = describeFailure(label, failure);
    assert.equal(report.stage, 'commit');
    assert.equal(report.errorClass, 'QuotaExceeded');
    assert.match(report.text, /browser storage/i);
    assert.match(report.text, /commit/);
    // The storage guidance appears once, not once per wrapping.
    assert.equal(report.text.match(/untouched/g)?.length, 1);
  });

test('each stage keeps its own name and class', async () => {
  const cases = [
    ['open', new DOMException('', 'UnknownError'), 'Unknown'],
    ['fetch', new TypeError('Failed to fetch'), 'NetworkError'],
    ['fetch', new Error('Terminal download failed (HTTP 503).'),
      'NetworkError'],
    ['hash', new Error('Terminal ZIP part-00 failed its SHA-256.'),
      'IntegrityError'],
    ['extract', new Error('Invalid Terminal ZIP: missing end record.'),
      'IntegrityError'],
    ['commit', new DOMException('x', 'QuotaExceededError'), 'QuotaExceeded'],
    ['status', new DOMException('x', 'AbortError'), 'AbortError'],
  ];
  assert.deepEqual([...new Set(cases.map(([stage]) => stage))].sort(),
    [...installStages].sort());
  for (const [stage, thrown, errorClass] of cases) {
    const failure = await inStage(stage, async () => { throw thrown; })
      .catch(error => error);
    assert.equal(failure.stage, stage);
    assert.equal(failure.errorClass, errorClass);
    assert.notEqual(failure.message.trim(), '');
  }
});

test('the innermost stage wins and a value passes through untouched',
  async () => {
    const inner = await inStage('hash', () => {
      throw new Error('no match');
    }).catch(error => error);
    const outer = await inStage('fetch', () => { throw inner; })
      .catch(error => error);
    assert.equal(outer, inner);
    assert.equal(outer.stage, 'hash');
    assert.equal(await inStage('fetch', async () => 7), 7);
  });

test('a hostile throw inside a stage still becomes a stage error',
  async () => {
    for (const thrown of hostile()) {
      const failure = await inStage('extract', () => { throw thrown; })
        .catch(error => error);
      assert.ok(failure instanceof InstallStageError, String(typeof thrown));
      assert.equal(failure.stage, 'extract');
      assert.match(failure.message, /\S/);
    }
  });

test('the diagnostics record keeps the stage and class, never the message',
  async () => {
    const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
    const where = ['', 'home', 'someone'].join('/');
    const secret = `write ${where}/app?token=hunter2 failed`;
    const failure = await inStage('commit', () => {
      throw new DOMException(secret, 'QuotaExceededError');
    }).catch(error => error);
    // Positive trigger: the failure reaches the record with its sanitized
    // fields, and the screen text still carries the raw wording.
    const report = describeFailure(label, failure);
    assert.ok(report.text.includes('hunter2'));
    diagnostics.installer.fail(report.stage, report.errorClass);
    const text = diagnostics.toText();
    assert.deepEqual(JSON.parse(text).installer.lastFailure,
      { stage: 'commit', errorClass: 'QuotaExceeded' });
    assert.ok(!/hunter2|someone/.test(text));
    diagnostics.installer.clear();
    assert.equal(JSON.parse(diagnostics.toText()).installer.lastFailure,
      undefined);
  });
