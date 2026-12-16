import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORKLOADS } from '../tools/measure/contract.mjs';
import {
  buildFixtureManifest, tokenSequence, verifyFixtureManifest,
} from '../tools/measure/fixtures.mjs';

test('the fixture manifest is deterministic and verifies against regenerated token ids', () => {
  const first = buildFixtureManifest();
  const second = buildFixtureManifest();
  assert.deepEqual(first, second);
  const result = verifyFixtureManifest(first);
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  const big = first.prompts.find((p) => p.promptTokens === 3968 && p.partition === 'confirmation');
  assert.ok(big);
  assert.equal(tokenSequence(big.tokenSeed, big.promptTokens).length, 3968);
});

test('pilot, confirmation, tolerance and correctness prompt ids are disjoint partitions', () => {
  const manifest = buildFixtureManifest();
  const byPartition = {};
  for (const prompt of manifest.prompts) {
    (byPartition[prompt.partition] ??= []).push(prompt.promptId);
  }
  const all = Object.values(byPartition).flat();
  assert.equal(new Set(all).size, all.length);
  for (const partition of ['pilot', 'confirmation', 'tolerance', 'correctness']) {
    assert.ok(byPartition[partition].length >= 2, partition);
  }
  for (const workload of WORKLOADS) {
    for (const partition of ['pilot', 'confirmation']) {
      const found = manifest.prompts.filter(
        (p) => p.workloadId === workload.id && p.partition === partition);
      assert.equal(found.length, 3, `${workload.id} ${partition}`);
      for (const prompt of found) {
        assert.equal(prompt.promptTokens, workload.promptTokens);
        assert.equal(prompt.genSteps, workload.genSteps);
        assert.equal(prompt.capacityTokens, workload.capacityTokens);
      }
    }
  }
});

test('correctness prompts carry explicit pending reference fields, not invented expectations', () => {
  const manifest = buildFixtureManifest();
  const correctness = manifest.prompts.filter((p) => p.partition === 'correctness');
  assert.ok(correctness.length >= 2);
  for (const prompt of correctness) {
    assert.equal(Object.hasOwn(prompt, 'expectedNextTokenId'), true);
    assert.equal(prompt.expectedNextTokenId, null);
    assert.equal(prompt.marginStatus, 'pending-reference-freeze');
  }
});

test('additional F6: a correct token hash does not excuse changed workload dimensions', () => {
  const manifest = buildFixtureManifest();
  assert.equal(verifyFixtureManifest(manifest).ok, true);
  for (const field of ['genSteps', 'capacityTokens']) {
    const changed = structuredClone(manifest);
    changed.prompts.find(p => p.workloadId === 'w3968x128')[field] += 1;
    assert.ok(verifyFixtureManifest(changed).issues.some(i => i.code === 'fixture-size-mismatch'), field);
  }
});

test('a tampered seed or a leaked prompt id fails verification', () => {
  const manifest = buildFixtureManifest();
  assert.equal(verifyFixtureManifest(manifest).ok, true);
  const tampered = structuredClone(manifest);
  tampered.prompts[0].tokenSeed += 1;
  const tamperedResult = verifyFixtureManifest(tampered);
  assert.equal(tamperedResult.ok, false);
  assert.ok(tamperedResult.issues.some((i) => i.code === 'fixture-hash-mismatch'));

  const leaked = structuredClone(manifest);
  const conf = leaked.prompts.find((p) => p.partition === 'confirmation');
  const pilot = leaked.prompts.find((p) => p.partition === 'pilot');
  conf.promptId = pilot.promptId;
  const leakedResult = verifyFixtureManifest(leaked);
  assert.equal(leakedResult.ok, false);
  assert.ok(leakedResult.issues.some((i) => i.code === 'fixture-partition-overlap'));
});
