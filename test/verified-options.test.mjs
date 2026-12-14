import assert from 'node:assert/strict';
import { test } from 'node:test';
import { models } from '../public/model-catalog.js';
import {
  CONFIGURING_LOCAL_INFERENCE_PROTOCOL, REVIEWED_EVIDENCE,
  configurationIdentityFor, validateVerifiedEvidence,
  verifiedEvidenceFor,
} from '../public/components/verified-options.ts';

// Synthetic fixtures only: these hashes and references exist solely to
// exercise the validator shapes in tests. They are never shipped as
// evidence; the reviewed registry itself is empty.
const HASH = 'a'.repeat(64);
const NOW = new Date('2026-06-01T00:00:00Z');
const sampler = { temp: 0.8, top_p: 0.9, max_tokens: 512, seed: 42 };
const identity = {
  modelId: '0.9B/1B-Q4_K_M',
  repo: 'IFM/K2-Horizon-0.9B-GGUF',
  revision: '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef',
  artifactSha256: HASH,
  templateSha256: 'b'.repeat(64),
  quantization: 'Q4_K_M',
  runtimeName: '@wllama/wllama',
  runtimeVersion: '4.0.0',
  requestedBackend: 'cpu',
  backend: 'cpu',
  deviceClass: 'wasm-cpu',
  tokenizerSha256: 'd'.repeat(64),
  observedArtifactSha256: HASH,
  observedTemplateSha256: 'b'.repeat(64),
  observedTokenizerSha256: 'd'.repeat(64),
  task: 'chat',
  contextTokens: 4096,
  sampler,
  thinkingMode: 'default',
};
function reference(kind, recordedAt = '2026-01-01T00:00:00Z') {
  return {
    kind, uri: `https://example.invalid/${kind}`,
    sha256: 'c'.repeat(64), recordedAt,
  };
}
function evidence(overrides = {}) {
  return {
    identity,
    protocol: { ...CONFIGURING_LOCAL_INFERENCE_PROTOCOL },
    validUntil: '2027-01-01T00:00:00Z',
    references: [
      reference('publisher-guidance'),
      reference('template-stop'),
      reference('generation'),
      reference('generation-followup'),
      reference('prompt-token-ids'),
      reference('effective-sampler'),
      reference('held-out-seed'),
      reference('backend-fallback-check'),
      reference('independent-replay', '2026-01-02T00:00:00Z'),
      reference('artifact-identity'),
    ],
    performance: {
      reference: reference('performance'),
      origin: 'reference',
      deviceClass: 'wasm-cpu',
      ttftMs: 900,
      promptTokensPerSecond: 40,
      decodeTokensPerSecond: 25,
      stabilityRuns: 5,
      thresholds: {
        maxTtftMs: 1000,
        minPromptTokensPerSecond: 30,
        minDecodeTokensPerSecond: 20,
        minStabilityRuns: 3,
      },
    },
    ...overrides,
  };
}

test('exact identity with complete hashed evidence qualifies', () => {
  const entry = evidence();
  assert.deepEqual(validateVerifiedEvidence(entry), entry);
  assert.deepEqual(verifiedEvidenceFor(identity, [entry], NOW), entry);
  // Any changed setting loses the badge against the same evidence.
  assert.equal(verifiedEvidenceFor(
    { ...identity, thinkingMode: 'off' }, [entry], NOW), undefined);
  assert.equal(verifiedEvidenceFor(
    { ...identity, backend: 'gpu', deviceClass: 'webgpu' },
    [entry], NOW), undefined);
  assert.equal(verifiedEvidenceFor(
    { ...identity, sampler: { ...sampler, temp: 0.2 } },
    [entry], NOW), undefined);
  assert.equal(verifiedEvidenceFor(
    { ...identity, revision: 'd'.repeat(40) }, [entry], NOW), undefined);
});

test('protocol pin and per-check references are enforced', () => {
  const noProtocol = evidence();
  delete noProtocol.protocol;
  assert.equal(validateVerifiedEvidence(noProtocol), undefined);
  const wrongHash = evidence({
    protocol: { name: 'configuring-local-inference',
      sha256: 'f'.repeat(64) },
  });
  assert.equal(validateVerifiedEvidence(wrongHash), undefined);
  const wrongName = evidence({
    protocol: { name: 'some-other-protocol',
      sha256: CONFIGURING_LOCAL_INFERENCE_PROTOCOL.sha256,
      methodSha256: CONFIGURING_LOCAL_INFERENCE_PROTOCOL.methodSha256 },
  });
  assert.equal(validateVerifiedEvidence(wrongName), undefined);
  const wrongMethod = evidence({
    protocol: { ...CONFIGURING_LOCAL_INFERENCE_PROTOCOL,
      methodSha256: 'f'.repeat(64) },
  });
  assert.equal(validateVerifiedEvidence(wrongMethod), undefined);
  const noMethod = evidence();
  delete noMethod.protocol.methodSha256;
  assert.equal(validateVerifiedEvidence(noMethod), undefined);
  for (const missing of ['independent-replay', 'generation-followup',
    'artifact-identity', 'generation', 'prompt-token-ids',
    'effective-sampler', 'held-out-seed', 'backend-fallback-check']) {
    const incomplete = evidence({
      references: evidence().references.filter(ref => ref.kind !== missing),
    });
    assert.equal(validateVerifiedEvidence(incomplete), undefined, missing);
  }
  const earlyReplay = evidence();
  earlyReplay.references = earlyReplay.references.map(ref =>
    ref.kind === 'independent-replay'
      ? { ...ref, recordedAt: '2025-12-01T00:00:00Z' } : ref);
  assert.equal(validateVerifiedEvidence(earlyReplay), undefined);
  // Fallback placement never matches: same requested backend with a
  // different observed device class is a different configuration.
  const entry = evidence();
  assert.equal(verifiedEvidenceFor(
    { ...identity, deviceClass: 'webgpu' }, [entry], NOW), undefined);
  // Observed hashes must equal the expected hashes in the same
  // record, and the requested backend must equal the observed
  // effective backend; either mismatch is never evidence.
  const observedMismatch = evidence();
  observedMismatch.identity = {
    ...identity, observedArtifactSha256: 'e'.repeat(64),
  };
  assert.equal(validateVerifiedEvidence(observedMismatch), undefined);
  const requestedMismatch = evidence();
  requestedMismatch.identity = { ...identity, requestedBackend: 'gpu' };
  assert.equal(validateVerifiedEvidence(requestedMismatch), undefined);
});

test('boolean attestation and incomplete evidence never qualify', () => {
  assert.equal(validateVerifiedEvidence({ verified: true }), undefined);
  assert.equal(validateVerifiedEvidence(null), undefined);
  assert.equal(validateVerifiedEvidence('verified'), undefined);
  const missingGeneration = evidence({
    references: [reference('publisher-guidance'),
      reference('template-stop')],
  });
  assert.equal(validateVerifiedEvidence(missingGeneration), undefined);
  const shortHash = evidence();
  shortHash.references[2] = { ...shortHash.references[2], sha256: 'abc' };
  assert.equal(validateVerifiedEvidence(shortHash), undefined);
  const upperHash = evidence();
  upperHash.identity = { ...identity, artifactSha256: 'A'.repeat(64) };
  assert.equal(validateVerifiedEvidence(upperHash), undefined);
});

test('performance must meet its own recorded thresholds', () => {
  const slow = evidence();
  slow.performance = { ...slow.performance, ttftMs: 1500 };
  assert.equal(validateVerifiedEvidence(slow), undefined);
  const fewRuns = evidence();
  fewRuns.performance = { ...fewRuns.performance, stabilityRuns: 2 };
  assert.equal(validateVerifiedEvidence(fewRuns), undefined);
  const wrongDevice = evidence();
  wrongDevice.performance = {
    ...wrongDevice.performance, deviceClass: 'webgpu',
  };
  assert.equal(validateVerifiedEvidence(wrongDevice), undefined);
});

test('stale evidence loses the badge', () => {
  const stale = evidence({ validUntil: '2026-02-01T00:00:00Z' });
  assert.ok(validateVerifiedEvidence(stale));
  assert.equal(verifiedEvidenceFor(identity, [stale], NOW), undefined);
  const future = evidence({ validUntil: '2025-01-01T00:00:00Z' });
  assert.equal(validateVerifiedEvidence(future), undefined);
});

function observedFor(entry, overrides = {}) {
  return {
    requestedBackend: 'cpu',
    observedBackend: 'cpu',
    observedDeviceClass: 'wasm-cpu',
    runtimeName: '@wllama/wllama',
    runtimeVersion: '4.0.0',
    observedArtifactSha256: entry.artifactSha256,
    observedTemplateSha256: entry.templateSha256,
    observedTokenizerSha256: 'd'.repeat(64),
    ...overrides,
  };
}

test('shipped reviewed registry is empty and qualifies nothing', () => {
  assert.equal(REVIEWED_EVIDENCE.length, 0);
  const entry = models.find(model => model.id === '0.9B/1B-Q4_K_M');
  const real = configurationIdentityFor(entry, {
    ...observedFor(entry), thinkingMode: 'default', sampler,
  });
  assert.ok(real);
  assert.equal(verifiedEvidenceFor(real, REVIEWED_EVIDENCE, NOW),
    undefined);
  assert.equal(verifiedEvidenceFor(real, undefined, NOW), undefined);
});

test('identity builder parses catalog entries fail-closed', () => {
  const entry = models.find(model => model.id === '0.9B/1B-Q4_K_M');
  const built = configurationIdentityFor(entry, {
    requestedBackend: 'gpu',
    observedBackend: 'gpu',
    observedDeviceClass: 'webgpu',
    runtimeName: '@wllama/wllama',
    runtimeVersion: '4.0.0',
    observedArtifactSha256: entry.artifactSha256,
    observedTemplateSha256: entry.templateSha256,
    observedTokenizerSha256: 'd'.repeat(64),
    thinkingMode: 'on', sampler,
  });
  assert.equal(built.repo, 'IFM/K2-Horizon-0.9B-GGUF');
  assert.equal(built.revision,
    '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef');
  assert.equal(built.quantization, 'Q4_K_M');
  assert.equal(built.backend, 'gpu');
  assert.equal(built.deviceClass, 'webgpu');
  assert.equal(built.runtimeName, '@wllama/wllama');
  assert.equal(built.thinkingMode, 'on');
  // A requested backend alone proves nothing: without explicitly
  // observed effective backend/device and runtime, no identity is
  // synthesized and nothing can qualify.
  assert.equal(configurationIdentityFor(entry, {
    backend: 'cpu', thinkingMode: 'default', sampler,
  }), undefined);
  assert.equal(configurationIdentityFor(entry, {
    observedBackend: 'cpu', thinkingMode: 'default', sampler,
  }), undefined);
  assert.equal(configurationIdentityFor(entry, {
    ...observedFor(entry, { observedDeviceClass: '' }),
    thinkingMode: 'default', sampler,
  }), undefined);
  // Actual backend differing from the requested backend (fallback)
  // is rejected outright, even with complete observed fields.
  assert.equal(configurationIdentityFor(entry, {
    ...observedFor(entry, { requestedBackend: 'gpu' }),
    thinkingMode: 'default', sampler,
  }), undefined);
  // Observed artifact/template hashes must equal the catalog
  // expectations; a missing observed tokenizer hash proves nothing.
  assert.equal(configurationIdentityFor(entry, {
    ...observedFor(entry, { observedArtifactSha256: 'e'.repeat(64) }),
    thinkingMode: 'default', sampler,
  }), undefined);
  assert.equal(configurationIdentityFor(entry, {
    ...observedFor(entry, { observedTemplateSha256: 'e'.repeat(64) }),
    thinkingMode: 'default', sampler,
  }), undefined);
  assert.equal(configurationIdentityFor(entry, {
    ...observedFor(entry, { observedTokenizerSha256: undefined }),
    thinkingMode: 'default', sampler,
  }), undefined);
  const onnx = models.find(model => model.id === 'k2-onnx');
  assert.equal(configurationIdentityFor(onnx, {
    observedBackend: 'webnn',
    observedDeviceClass: 'webnn',
    runtimeName: 'onnxruntime-web',
    runtimeVersion: '1.31.1',
    thinkingMode: 'default', sampler,
  }), undefined);
  assert.equal(configurationIdentityFor(
    { ...entry, artifactSha256: undefined }, {
      ...observedFor(entry), thinkingMode: 'default', sampler,
    }), undefined);
  assert.equal(configurationIdentityFor(entry, {
    ...observedFor(entry), thinkingMode: 'default',
    sampler: { ...sampler, temp: Number.NaN },
  }), undefined);
});
