// Deterministic prompt fixtures for tabrun-measure/v1.
//
// These are seeded token-id sequences for timing/correctness mechanics.
// They are NOT natural-language prompts and NOT a real tokenizer's output:
// token ids are reproducible integers in [0, vocabMaxExclusive). A
// campaign that needs tokenizer-valid text must use a real tokenizer and
// the held-out reference freeze (see docs/hybrid-measurement-contract.md).

import {createHash} from 'node:crypto';
import {WORKLOADS} from './contract.mjs';

export const FIXTURE_SCHEMA = 'tabrun-measure-fixtures/v1';
export const DEFAULT_VOCAB_MAX_EXCLUSIVE = 32000;

export function tokenSequence(seed, count, vocabMaxExclusive = DEFAULT_VOCAB_MAX_EXCLUSIVE) {
  let state = (seed >>> 0) || 1;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const ids = [];
  for (let i = 0; i < count; i += 1) {
    ids.push(Math.floor(next() * vocabMaxExclusive));
  }
  return ids;
}

export function sha256OfTokenIds(tokenIds) {
  return createHash('sha256').update(tokenIds.join(',')).digest('hex');
}

export function buildFixtureManifest(options = {}) {
  const vocabMaxExclusive = options.vocabMaxExclusive ?? DEFAULT_VOCAB_MAX_EXCLUSIVE;
  const pilotCount = options.pilotCountPerWorkload ?? 3;
  const confirmationCount = options.confirmationCountPerWorkload ?? 3;
  const prompts = [];
  for (const workload of WORKLOADS) {
    const partitions = [
      ['pilot', pilotCount],
      ['confirmation', confirmationCount],
      ['tolerance', 1],
      ['correctness', 1],
    ];
    for (const [partition, count] of partitions) {
      for (let i = 0; i < count; i += 1) {
        const promptId = `${partition}-${workload.id}-${i}`;
        const tokenSeed = options.seedFor
          ? options.seedFor(partition, workload.id, i)
          : defaultSeed(partition, workload.id, i);
        const tokenIds = tokenSequence(tokenSeed, workload.promptTokens, vocabMaxExclusive);
        prompts.push({
          promptId,
          partition,
          workloadId: workload.id,
          promptTokens: workload.promptTokens,
          genSteps: workload.genSteps,
          capacityTokens: workload.capacityTokens,
          tokenSeed,
          tokenIdsSha256: sha256OfTokenIds(tokenIds),
          tokenIds,
          expectedNextTokenId: null,
          marginStatus: 'pending-reference-freeze',
          source: 'seeded-token-ids',
        });
      }
    }
  }
  return {
    schema: FIXTURE_SCHEMA,
    vocabMaxExclusive,
    generatedBy: 'tools/measure/make-fixtures.mjs',
    prompts,
  };
}

function defaultSeed(partition, workloadId, index) {
  const text = `${partition}:${workloadId}:${index}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function verifyFixtureManifest(manifest, options = {}) {
  const issues = [];
  const push = (code, field) => issues.push({code, field});
  if (manifest === null || typeof manifest !== 'object' || manifest.schema !== FIXTURE_SCHEMA) {
    push('fixture-schema-mismatch', 'schema');
    return {ok: false, issues};
  }
  const vocabMaxExclusive = manifest.vocabMaxExclusive ?? DEFAULT_VOCAB_MAX_EXCLUSIVE;
  const prompts = Array.isArray(manifest.prompts) ? manifest.prompts : [];
  const seenIds = new Map();
  for (let i = 0; i < prompts.length; i += 1) {
    const prompt = prompts[i];
    const field = `prompts[${i}]`;
    if (prompt === null || typeof prompt !== 'object') {
      push('fixture-malformed', field);
      continue;
    }
    if (seenIds.has(prompt.promptId)) {
      if (seenIds.get(prompt.promptId) !== prompt.partition) {
        push('fixture-partition-overlap', field);
      } else {
        push('fixture-duplicate-prompt', field);
      }
    }
    seenIds.set(prompt.promptId, prompt.partition);
    const workload = WORKLOADS.find((w) => w.id === prompt.workloadId);
    if (!workload) {
      push('fixture-workload-unknown', field);
      continue;
    }
    if (prompt.promptTokens !== workload.promptTokens || prompt.genSteps !== workload.genSteps
      || prompt.capacityTokens !== workload.capacityTokens) {
      push('fixture-size-mismatch', field);
    }
    if (!Array.isArray(prompt.tokenIds) || prompt.tokenIds.length !== workload.promptTokens) {
      push('fixture-malformed', field);
      continue;
    }
    if (prompt.tokenIds.some((id) => !Number.isInteger(id) || id < 0 || id >= vocabMaxExclusive)) {
      push('fixture-token-out-of-range', field);
    }
    const recomputed = sha256OfTokenIds(prompt.tokenIds);
    if (recomputed !== prompt.tokenIdsSha256) push('fixture-hash-mismatch', field);
    if (Number.isInteger(prompt.tokenSeed)) {
      const regenerated = tokenSequence(prompt.tokenSeed, workload.promptTokens, vocabMaxExclusive);
      if (sha256OfTokenIds(regenerated) !== prompt.tokenIdsSha256) {
        push('fixture-hash-mismatch', field);
      }
    }
  }
  const validPrompts = prompts.filter((p) => p !== null && typeof p === 'object');
  for (const partition of ['pilot', 'confirmation', 'tolerance', 'correctness']) {
    if (!validPrompts.some((p) => p.partition === partition)) {
      push('fixture-partition-empty', `prompts.${partition}`);
    }
  }
  if (options.requirePartitions) {
    for (const partition of options.requirePartitions) {
      if (!validPrompts.some((p) => p.partition === partition)) {
        push('fixture-partition-empty', `prompts.${partition}`);
      }
    }
  }
  return {ok: issues.length === 0, issues};
}
