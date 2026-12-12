import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {readAuthorization} from './authorization.mjs';
import {acceptedStructuralReport} from './gate-a.mjs';

const downgrade = {code: 'capability-downgrade', id: 'search', message: 'Removed output'};
const context = {tree: 'a'.repeat(40), baseline: 'b'.repeat(64),
  now: Date.parse('2026-12-08T00:00:00Z')};
const decision = {schemaVersion: 1, tree: context.tree,
  baselineSha256: context.baseline, expiresAt: '2026-12-09T00:00:00Z',
  decision: 'Audit decision for the removal', issues: [downgrade]};

async function writeDecision(t, record) {
  const policy = await mkdtemp(join(tmpdir(), 'omp-authorization-'));
  t.after(() => rm(policy, {recursive: true, force: true}));
  await mkdir(join(policy, 'authorizations'));
  await writeFile(join(policy, 'authorizations', `${context.tree}.json`),
    JSON.stringify(record));
  return policy;
}

function report(issues) {
  return {schemaVersion: 1, status: issues.length ? 'blocked' : 'static-passed',
    phases: {baseline: {status: 'pass'}, release: {status: 'pass'}, A: {
      status: issues.length ? 'fail' : 'pass',
      error: `Gate A reported ${issues.length} structural issue(s)`,
      evidence: {ok: !issues.length, issues},
    }}};
}

test('authorization applies only to its exact tree and previous baseline', async t => {
  const policy = await writeDecision(t, decision);
  assert.deepEqual(await readAuthorization(policy, context), [downgrade]);
  assert.equal(await readAuthorization(policy, {...context, tree: 'c'.repeat(40)}), null);
  await assert.rejects(readAuthorization(policy, {...context, baseline: 'c'.repeat(64)}),
    /Invalid or expired downgrade authorization/);
  await assert.rejects(readAuthorization(policy, {
    ...context, now: Date.parse(decision.expiresAt),
  }), /Invalid or expired downgrade authorization/);
});

test('the policy cannot pick up a candidate-controlled exception directory', async t => {
  const candidate = await writeDecision(t, decision);
  const policy = await writeDecision(t, decision);
  const records = join(policy, 'authorizations');
  await rm(records, {recursive: true});
  await symlink(join(candidate, 'authorizations'), records);
  await assert.rejects(readAuthorization(policy, context), /protected directory/);
});

test('a compatibility exception cannot waive a broken browser adapter', async t => {
  const policy = await writeDecision(t, {...decision, issues: [
    {...downgrade, code: 'broken-adapter'},
  ]});
  await assert.rejects(readAuthorization(policy, context),
    /Invalid or expired downgrade authorization/);
});

test('an unapproved downgrade fails even if release integrity passed', () => {
  assert.equal(acceptedStructuralReport(report([]), 0, null), true);
  assert.equal(acceptedStructuralReport(report([downgrade]), 1, null), false);
});

test('a valid human decision waives exactly the observed downgrade', () => {
  const record = report([downgrade]);
  assert.equal(acceptedStructuralReport(record, 1, [downgrade]), true);
  assert.equal(acceptedStructuralReport(report([downgrade, {
    code: 'invalid-transformation', id: 'runtime', message: 'Transformation drift',
  }]), 1, [downgrade]), false);
  assert.equal(acceptedStructuralReport(record, 1, [
    {...downgrade, message: 'Different effect'},
  ]), false);
  record.phases.release.status = 'fail';
  assert.equal(acceptedStructuralReport(record, 1, [downgrade]), false);
});
