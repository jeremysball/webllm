import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {readApprovedBaseline} from './baseline.mjs';

const baselineName = 'approved-release.json';
const digestName = 'approved-release.sha256';
const released = {
  schemaVersion: 1,
  release: {version: '1.2.3', commit: 'a'.repeat(40), sha256: 'b'.repeat(64)},
  capabilities: {},
  platformCapabilities: {},
  surface: {},
};

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'omp-policy-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function writeApproved(dir) {
  const content = JSON.stringify(released);
  const sha256 = createHash('sha256').update(content).digest('hex');
  await writeFile(join(dir, baselineName), content);
  await writeFile(join(dir, digestName), `${sha256}\n`);
  return sha256;
}

test('the CI entry point ignores a self-consistent candidate baseline', async t => {
  const trusted = await directory(t);
  const candidate = await directory(t);
  const policyPath = 'scripts/omp-compat/policy';
  const policy = join(trusted, policyPath);
  await mkdir(policy, {recursive: true});
  await cp(new URL('./', import.meta.url), policy, {
    recursive: true,
    filter: path => ![baselineName, digestName].includes(basename(path)),
  });
  const candidatePolicy = join(candidate, policyPath);
  await mkdir(candidatePolicy, {recursive: true});
  await writeApproved(candidatePolicy);
  await assert.rejects(
    promisify(execFile)(process.execPath, [join(policy, 'verify-pr.mjs'), candidate],
      {cwd: candidate}),
    error => error.stderr.includes(`No approved release baseline: missing ${policy}`),
  );
});

test('uses the digest of the exact approved release bytes', async t => {
  const policy = await directory(t);
  const sha256 = await writeApproved(policy);
  assert.deepEqual(await readApprovedBaseline(policy), {
    path: join(policy, baselineName), sha256, release: released.release,
  });
});

test('rejects a substituted baseline with the approved digest left in place', async t => {
  const policy = await directory(t);
  await writeApproved(policy);
  await writeFile(join(policy, baselineName), JSON.stringify({schemaVersion: 1}));
  await assert.rejects(readApprovedBaseline(policy), /digest does not match/);
});

test('fails closed until a release baseline is approved', async t => {
  const policy = await directory(t);
  await assert.rejects(readApprovedBaseline(policy), /No approved release baseline/);
});

test('rejects a baseline symlink wired to candidate-controlled files', async t => {
  const policy = await directory(t);
  const candidate = await directory(t);
  await writeApproved(candidate);
  for (const file of [baselineName, digestName]) {
    await symlink(join(candidate, file), join(policy, file));
  }
  await assert.rejects(readApprovedBaseline(policy), /must be a regular file/);
});
