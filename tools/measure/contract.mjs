// tabrun-measure/v1: versioned measurement contract for hybrid
// feasibility evidence. Contract version 1.4
// (see docs/hybrid-measurement-contract.md). The validator computes the
// six verdicts from evidence; claim fields never self-certify, and every
// evidence boolean needs raw refs verified against provenance files
// (options.verifyFile returns {sha256, bytes, records?, preregistration?},
// indexing collector records and parsing the preregistration artifact).
// Without a verifier nothing resolves and no PASS can compute.

import {analyzePairs, expectedOrderSequence} from './analysis.mjs';

export const SCHEMA = 'tabrun-measure/v1';
export const CONTRACT_VERSION = '1.4';

export const WORKLOADS = [
  {id: 'w32x64', promptTokens: 32, genSteps: 64, capacityTokens: 1024},
  {id: 'w512x64', promptTokens: 512, genSteps: 64, capacityTokens: 1024},
  {id: 'w3968x128', promptTokens: 3968, genSteps: 128, capacityTokens: 4096},
];

export const GRAMMAR_ENGINES = ['cpu', 'igpu', 'npu'];
export const ENGINES = ['cpu', 'igpu', 'npu', 'gpu', 'unknown'];
export const EVIDENCE_KINDS = [
  'graph-device-telemetry', 'buffer-assignment', 'backend-counter', 'trace',
  'disabled-engine-control',
];
export const PRACTICAL_RULE = {
  minReductionPct: 10,
  maxP95RegressionPct: 5,
  bootstrapLevel: 0.95,
  bootstrapResamples: 2000,
};
export const TARGET_HOST = {
  class: 'target-265u',
  cpu: 'Intel Core Ultra 7 265U',
  ramGb: 32,
  igpuPeakInt8Tops: 8,
  npuPeakInt8Tops: 12,
};

export const BLOCKING_CODES = new Set([
  'substantive-misclaim', 'substantive-attribution-unknown',
  'attribution-uncorrelated', 'attribution-evidence-incomplete', 'attribution-record-invalid',
  'negative-control-undetected', 'canary-undetected',
  'correctness-fixture-prompts',
]);
export const INVALIDATING_CODES = new Set([
  'schema-mismatch', 'model-hash-missing', 'tokenizer-hash-missing',
  'precision-missing', 'cache-identity-missing', 'git-sha-missing',
  'provenance-raw-missing', 'pass-claim-on-simulated', 'pass-claim-off-target',
  'pass-claim-unsupported', 'evidence-ref-missing', 'cross-family-pooling',
  'family-mismatch', 'run-family-mismatch-model', 'duplicate-run',
  'pair-incomplete', 'order-unbalanced', 'order-seed-missing',
  'partition-mixing', 'workload-size-mismatch', 'workload-mismatch',
  'timing-not-synchronized', 'pair-phase-invalid',
  'run-instability', 'memory-pressure-run', 'thermal-not-recorded',
  'prefix-reuse-not-disabled', 'memory-kv-mismatch',
  'memory-unknown-unexplained', 'wasm32-addressability',
  'control-missing', 'control-not-executed', 'canary-missing',
  'tolerance-freeze-missing', 'tolerance-ungrounded',
  'tolerance-freeze-after-device', 'tolerance-input-overlap',
  'reference-not-independent', 'pilot-warmups-insufficient',
  'pilot-pairs-insufficient', 'preregistration-missing',
  'confirmation-sessions-invalid', 'confirmation-session-undeclared',
  'confirmation-underfilled', 'confirmation-overfilled',
  'preregistration-after-confirmation', 'preregistration-invalid', 'invalid-run',
  'no-second-engine-substantive-op',
]);

const SHA256 = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40,64}$/;
const SUBSTANTIVE_KINDS = new Set([
  'matmul', 'gemm', 'attention', 'projection', 'head-projection', 'conv',
  'linear', 'ffn', 'mlp', 'embedding',
]);
const OFFLINE_SEQUENCE_FIELDS = [
  'provisioned', 'browserClosed', 'disconnected', 'relaunchedViaEntry',
  'promptAnswered', 'followUpSameConversation', 'stopped', 'freshConversation',
  'networkDisabled', 'localModelUsed',
];
const TELEMETRY_KINDS = new Set(['graph-device-telemetry', 'buffer-assignment']);
const PHYSICAL_KINDS = new Set(['backend-counter', 'trace']);
const UNKNOWN_BUDGET_FIELDS = [
  'scratchBytes', 'jsHeapBytes', 'wasmAddressSpaceBytes', 'driverBytes', 'osHeadroomBytes',
  'stagingPeakBytes', 'weightsLiveBytes',
];
const WASM32_LIMIT = 4294967296;

// Report-local runId and rawRef are not collector fields.
const RAW_RUN_FIELDS = [
  'pairId', 'sessionId', 'partition', 'arm', 'family', 'promptId', 'workloadId',
  'orderPattern', 'phaseKind', 'synchronized', 'e2eMs', 'ttftMs',
  'promptTokPerS', 'decodeTokPerS', 'p95ItlMs', 'startedAt', 'instability',
  'memoryPressure', 'thermalState', 'prefixReuseDisabled',
];
const PAIR_IDENTITY_FIELDS = ['sessionId', 'workloadId', 'promptId'];

function positiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function boundAttribution(op, raw) {
  const evidenceKind = op.evidence.kind;
  if (!isPlainObject(raw) || raw.recordType !== 'op-attribution'
    || raw.sourceRecordId !== op.evidence.sourceRecordId
    || raw.evidenceKind !== evidenceKind
    || typeof raw.opId !== 'string' || raw.opId === '' || raw.opId !== op.id
    || typeof raw.stage !== 'string' || raw.stage === '' || raw.stage !== op.stage
    || raw.opKind !== op.kind || raw.observedEngine !== op.observedEngine
    || raw.correlationRef !== op.correlationRef
    || !Array.isArray(raw.layers) || raw.layers.length !== 2
    || !raw.layers.every(layer => Number.isSafeInteger(layer) && layer >= 0)
    || raw.layers[0] > raw.layers[1]
    || !Array.isArray(op.layers) || op.layers.length !== 2
    || !raw.layers.every((layer, i) => layer === op.layers[i])) return false;

  if (evidenceKind === 'backend-counter') return positiveSafeInteger(raw.counterDelta);
  if (evidenceKind === 'trace') return positiveSafeInteger(raw.activeDurationNs);
  return TELEMETRY_KINDS.has(evidenceKind);
}

function samePairIdentity(split, control) {
  return PAIR_IDENTITY_FIELDS.every(field =>
    typeof split[field] === 'string' && split[field] !== '' && split[field] === control[field]);
}

export function kvCacheBytes(shape, slots) {
  return shape.layers * shape.kvHeads * shape.headDim * slots * shape.kvDtypeBytes * 2;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function issue(issues, code, field) {
  issues.push({code, field});
}

export function validateMeasureReport(report, options = {}) {
  const issues = [];
  if (!isPlainObject(report)) {
    return {
      ok: false,
      issues: [{code: 'schema-mismatch', field: 'report'}],
      computedVerdicts: null,
      evidenceClass: null,
      hostClass: null,
    };
  }
  if (report.schema !== SCHEMA
    || (report.contractVersion !== undefined && report.contractVersion !== CONTRACT_VERSION)) {
    issue(issues, 'schema-mismatch', 'schema');
  }

  const evidenceClass = typeof report.evidenceClass === 'string' ? report.evidenceClass : null;
  const host = isPlainObject(report.host) ? report.host : {};
  const hostClass = typeof host.class === 'string' ? host.class : null;
  const initialVerdict = evidenceClass === 'simulated' ? 'BLOCKED' : 'UNKNOWN';
  const computedVerdicts = {
    heterogeneous: initialVerdict, igpuNpu: initialVerdict, overlap: initialVerdict,
    benefit: initialVerdict, capacity: initialVerdict, offline: initialVerdict,
  };

  const provenance = isPlainObject(report.provenance) ? report.provenance : {};
  const rawRefs = Array.isArray(provenance.rawRefs) ? provenance.rawRefs : [];
  const rawRefEntries = rawRefs.filter(
    (ref) => isPlainObject(ref) && typeof ref.path === 'string' && ref.path !== ''
      && typeof ref.sha256 === 'string' && SHA256.test(ref.sha256)
      && Number.isInteger(ref.bytes) && ref.bytes > 0,
  );
  if (typeof provenance.recordedAt !== 'string' || provenance.recordedAt === ''
    || typeof provenance.collector !== 'string' || provenance.collector === ''
    || rawRefs.length === 0 || rawRefEntries.length !== rawRefs.length) {
    issue(issues, 'provenance-raw-missing', 'provenance');
  }
  // A sha only counts when a verifier confirms the file at that path:
  // matching sha256 and byte length. No verifier, no verified refs.
  const verifyFile = typeof options.verifyFile === 'function' ? options.verifyFile : null;
  const verifiedShaSet = new Set();
  const recordsBySha = new Map();
  const prereg = report.design?.confirmation?.preregistration;
  let verifiedPreregistration = null;
  if (verifyFile) {
    for (let i = 0; i < rawRefs.length; i += 1) {
      const ref = rawRefs[i];
      if (!isPlainObject(ref) || !rawRefEntries.includes(ref)) continue;
      let verified = null;
      try { verified = verifyFile(ref.path); } catch { verified = null; }
      if (verified && verified.sha256 === ref.sha256 && verified.bytes === ref.bytes) {
        verifiedShaSet.add(ref.sha256);
        if (verified.records) recordsBySha.set(ref.sha256, verified.records);
        if (ref.path === prereg?.artifactRef && ref.sha256 === prereg.sha256) {
          verifiedPreregistration = verified.preregistration;
        }
      } else {
        issue(issues, 'evidence-ref-missing', `provenance.rawRefs[${i}].path`);
      }
    }
  }
  const resolveSha = (sha) => typeof sha === 'string' && SHA256.test(sha) && verifiedShaSet.has(sha);
  const resolvePath = (path) => typeof path === 'string'
    && rawRefEntries.some((entry) => entry.path === path && verifiedShaSet.has(entry.sha256));
  const resolveArtifact = (path, sha) => typeof path === 'string' && typeof sha === 'string'
    && SHA256.test(sha) && verifiedShaSet.has(sha)
    && rawRefEntries.some((entry) => entry.path === path && entry.sha256 === sha);
  const refsResolvable = (block) => isPlainObject(block)
    && Array.isArray(block.rawRefs) && block.rawRefs.length > 0
    && block.rawRefs.every((sha) => resolveSha(sha));

  const git = isPlainObject(report.git) ? report.git : {};
  if (typeof git.sha !== 'string' || !GIT_SHA.test(git.sha)
    || typeof git.buildHash !== 'string' || git.buildHash === '') {
    issue(issues, 'git-sha-missing', 'git');
  }
  const browser = isPlainObject(report.browser) ? report.browser : {};
  if (typeof browser.version !== 'string' || browser.version === ''
    || typeof browser.crossOriginIsolated !== 'boolean') {
    issue(issues, 'browser-info-missing', 'browser');
  }

  const model = isPlainObject(report.model) ? report.model : {};
  if (typeof model.fileSha256 !== 'string' || !SHA256.test(model.fileSha256)
    || !Number.isInteger(model.fileBytes) || model.fileBytes <= 0) {
    issue(issues, 'model-hash-missing', 'model');
  }
  if (typeof model.tokenizerSha256 !== 'string' || !SHA256.test(model.tokenizerSha256)
    || typeof model.tokenizerId !== 'string' || model.tokenizerId === '') {
    issue(issues, 'tokenizer-hash-missing', 'model');
  }
  const precision = isPlainObject(model.precision) ? model.precision : {};
  if (!['weights', 'compute', 'kv'].every((k) => typeof precision[k] === 'string' && precision[k] !== '')) {
    issue(issues, 'precision-missing', 'model.precision');
  }

  const placement = isPlainObject(report.placement) ? report.placement : {};
  const cuts = Array.isArray(placement.cuts) ? placement.cuts : null;
  if (!cuts || cuts.length === 0
    || !Array.isArray(placement.cacheIdentityFields) || placement.cacheIdentityFields.length === 0
    || !placement.cacheIdentityFields.every((f) => typeof f === 'string' && f !== '')) {
    issue(issues, 'cache-identity-missing', 'placement.cacheIdentityFields');
  }

  const ops = Array.isArray(report.ops) ? report.ops : [];
  const attributedEngines = new Set();
  let hasNpuSubstantive = false;
  let hasIgpuSubstantive = false;
  let hasHeadAttributed = false;
  const telemetryByEngine = new Set();
  const physicalByEngine = new Set();
  const correlationRefs = new Set();
  for (let i = 0; i < ops.length; i += 1) {
    const op = isPlainObject(ops[i]) ? ops[i] : {};
    const field = `ops[${i}]`;
    if (!ENGINES.includes(op.requestedEngine) || !ENGINES.includes(op.observedEngine)
      || op.requestedEngine === 'gpu' || op.observedEngine === 'gpu') {
      issue(issues, 'substantive-attribution-unknown', field);
      continue;
    }
    if (op.substantive === true && !SUBSTANTIVE_KINDS.has(op.kind)) {
      issue(issues, 'substantive-misclaim', field);
      continue;
    }
    if (op.substantive === true && op.observedEngine === 'unknown') {
      issue(issues, 'substantive-attribution-unknown', field);
      continue;
    }
    if (op.substantive !== true) continue;
    const evidenceKind = isPlainObject(op.evidence) ? op.evidence.kind : null;
    if (!EVIDENCE_KINDS.includes(evidenceKind)) {
      issue(issues, 'substantive-attribution-unknown', field);
      continue;
    }
    const refId = isPlainObject(op.evidence) ? op.evidence.refId : null;
    if (!resolveSha(refId)) {
      issue(issues, 'evidence-ref-missing', `${field}.evidence.refId`);
      continue;
    }
    if (typeof op.correlationRef !== 'string' || op.correlationRef === '') {
      issue(issues, 'attribution-uncorrelated', `${field}.correlationRef`);
      continue;
    }
    const sourceId = op.evidence.sourceRecordId;
    const raw = typeof sourceId === 'string' && sourceId !== ''
      ? recordsBySha.get(refId)?.get(sourceId) : null;
    if (!boundAttribution(op, raw)) {
      issue(issues, 'attribution-record-invalid', `${field}.evidence`);
      continue;
    }
    correlationRefs.add(op.correlationRef);
    attributedEngines.add(op.observedEngine);
    if (op.observedEngine === 'npu') hasNpuSubstantive = true;
    if (op.observedEngine === 'igpu') hasIgpuSubstantive = true;
    if (op.stage === 'head') hasHeadAttributed = true;
    if (TELEMETRY_KINDS.has(evidenceKind)) telemetryByEngine.add(op.observedEngine);
    if (PHYSICAL_KINDS.has(evidenceKind)) physicalByEngine.add(op.observedEngine);
  }
  if (cuts !== null && cuts.length > 0) {
    if (attributedEngines.size < 2) {
      issue(issues, 'no-second-engine-substantive-op', 'ops');
    }
    if (attributedEngines.size > 0) {
      if (correlationRefs.size !== 1) {
        issue(issues, 'attribution-uncorrelated', 'ops');
      }
      const everyEngineComplete = [...attributedEngines]
        .every((engine) => telemetryByEngine.has(engine) && physicalByEngine.has(engine));
      if (!everyEngineComplete) {
        issue(issues, 'attribution-evidence-incomplete', 'ops');
      }
    }
  }

  const controls = isPlainObject(report.controls) ? report.controls : {};
  const disabledEngine = isPlainObject(controls.disabledEngine) ? controls.disabledEngine : null;
  if (!disabledEngine) {
    issue(issues, 'control-missing', 'controls.disabledEngine');
  } else if (disabledEngine.status !== 'executed'
    || typeof disabledEngine.positiveRefId !== 'string' || disabledEngine.positiveRefId === ''
    || typeof disabledEngine.zeroedRefId !== 'string' || disabledEngine.zeroedRefId === '') {
    issue(issues, 'control-not-executed', 'controls.disabledEngine');
  } else if (!resolveSha(disabledEngine.positiveRefId) || !resolveSha(disabledEngine.zeroedRefId)) {
    issue(issues, 'evidence-ref-missing', 'controls.disabledEngine');
  }
  const forcedFallback = isPlainObject(controls.forcedFallback) ? controls.forcedFallback : null;
  if (!forcedFallback) {
    issue(issues, 'control-missing', 'controls.forcedFallback');
  } else if (forcedFallback.status !== 'executed') {
    issue(issues, 'control-not-executed', 'controls.forcedFallback');
  } else if (!resolveSha(forcedFallback.refId)) {
    issue(issues, 'evidence-ref-missing', 'controls.forcedFallback.refId');
  }
  const corruptedInput = isPlainObject(controls.corruptedInput) ? controls.corruptedInput : null;
  if (!corruptedInput) {
    issue(issues, 'control-missing', 'controls.corruptedInput');
  } else if (corruptedInput.status === 'undetected') {
    issue(issues, 'negative-control-undetected', 'controls.corruptedInput');
  } else if (corruptedInput.status !== 'detected') {
    issue(issues, 'control-not-executed', 'controls.corruptedInput');
  } else if (!resolveSha(corruptedInput.refId)) {
    issue(issues, 'evidence-ref-missing', 'controls.corruptedInput.refId');
  }
  const canaries = isPlainObject(controls.canaries) ? controls.canaries : null;
  for (const name of ['cutHiddenStatePerturbation', 'kvSuffixCorruption', 'headInputCorruption']) {
    if (!canaries || !(name in canaries)) {
      issue(issues, 'canary-missing', `controls.canaries.${name}`);
    } else {
      const entry = canaries[name];
      const status = isPlainObject(entry) ? entry.status : entry;
      if (status !== 'detected') {
        issue(issues, 'canary-undetected', `controls.canaries.${name}`);
      } else if (!isPlainObject(entry) || !resolveSha(entry.refId)) {
        issue(issues, 'evidence-ref-missing', `controls.canaries.${name}.refId`);
      }
    }
  }

  const correctness = isPlainObject(report.correctness) ? report.correctness : {};
  const checks = isPlainObject(correctness.checks) ? correctness.checks : {};
  const checkEntryValid = (entry) => isPlainObject(entry) && entry.status === 'pass'
    && resolveSha(entry.refId);
  const greedy = isPlainObject(checks.greedyNextToken) ? checks.greedyNextToken : null;
  if (greedy && greedy.promptSource === 'fixture') {
    issue(issues, 'correctness-fixture-prompts', 'correctness.checks.greedyNextToken.promptSource');
  } else if (!greedy || greedy.promptSource !== 'tokenizer-reference') {
    issue(issues, 'correctness-check-missing', 'correctness.checks.greedyNextToken.promptSource');
  }
  if (greedy && greedy.status === 'pass' && !resolveSha(greedy.refId)) {
    issue(issues, 'evidence-ref-missing', 'correctness.checks.greedyNextToken.refId');
  }
  for (const name of ['cutIntermediate', 'kvSuffix', 'logits', 'fullBlock']) {
    if (!(name in checks)) {
      issue(issues, 'correctness-check-missing', `correctness.checks.${name}`);
    } else if (!isPlainObject(checks[name]) || checks[name].status !== 'pass') {
      issue(issues, 'correctness-check-missing', `correctness.checks.${name}`);
    } else if (!resolveSha(checks[name].refId)) {
      issue(issues, 'evidence-ref-missing', `correctness.checks.${name}.refId`);
    }
  }

  const freeze = isPlainObject(correctness.toleranceFreeze) ? correctness.toleranceFreeze : null;
  let freezeGrounded = false;
  if (!freeze) {
    issue(issues, 'tolerance-freeze-missing', 'correctness.toleranceFreeze');
  } else {
    const frozenMs = Date.parse(freeze.frozenAt);
    const heldOutMs = Date.parse(correctness.heldOutFirstDeviceAt);
    const artifactOk = resolveArtifact(freeze.artifactRef, freeze.sha256);
    const freezeIds = Array.isArray(freeze.inputPromptIds)
      ? freeze.inputPromptIds.filter((id) => typeof id === 'string' && id !== '') : [];
    const toleranceValid = (family) => {
      const tolerance = freeze.tolerances?.fp16?.[family];
      return isPlainObject(tolerance)
        && Number.isFinite(tolerance.atol) && tolerance.atol >= 0
        && Number.isFinite(tolerance.rtol) && tolerance.rtol >= 0;
    };
    const groundedRefs = freeze.refGrounding?.referenceRunRefs;
    const groundingOk = Array.isArray(groundedRefs) && groundedRefs.length > 0
      && groundedRefs.every((path) => resolvePath(path));
    const familiesOk = ['fullBlock', 'cut', 'kv', 'logits'].every(toleranceValid);
    if (!Number.isFinite(frozenMs) || !Number.isFinite(heldOutMs) || !artifactOk
      || freezeIds.length === 0 || !familiesOk || !groundingOk) {
      issue(issues, 'tolerance-ungrounded', 'correctness.toleranceFreeze');
    } else {
      freezeGrounded = true;
    }
    if (Number.isFinite(frozenMs) && Number.isFinite(heldOutMs) && frozenMs >= heldOutMs) {
      issue(issues, 'tolerance-freeze-after-device', 'correctness.toleranceFreeze.frozenAt');
      freezeGrounded = false;
    }
    const greedyIds = new Set(greedy && Array.isArray(greedy.promptIds) ? greedy.promptIds : []);
    const confirmationPromptIds = new Set(
      (Array.isArray(report.runs) ? report.runs : [])
        .filter((run) => isPlainObject(run) && run.partition === 'confirmation')
        .map((run) => run.promptId),
    );
    if (freezeIds.some((id) => greedyIds.has(id) || confirmationPromptIds.has(id))) {
      issue(issues, 'tolerance-input-overlap', 'correctness.toleranceFreeze.inputPromptIds');
      freezeGrounded = false;
    }
  }
  const reference = isPlainObject(correctness.reference) ? correctness.reference : null;
  if (!reference || reference.independent !== true
    || typeof reference.id !== 'string' || reference.id === '') {
    issue(issues, 'reference-not-independent', 'correctness.reference');
  } else if (!resolveSha(reference.refId)) {
    issue(issues, 'evidence-ref-missing', 'correctness.reference.refId');
  }
  const correctnessValid = freezeGrounded
    && reference !== null && reference.independent === true
    && typeof reference.id === 'string' && reference.id !== ''
    && resolveSha(reference.refId)
    && checkEntryValid(checks.cutIntermediate) && checkEntryValid(checks.kvSuffix)
    && checkEntryValid(checks.logits) && checkEntryValid(checks.fullBlock)
    && greedy !== null && greedy.status === 'pass' && resolveSha(greedy.refId)
    && greedy.promptSource === 'tokenizer-reference'
    && Number.isInteger(greedy.exactCount) && Number.isInteger(greedy.total)
    && greedy.total > 0 && greedy.exactCount === greedy.total;

  const declaredWorkloads = Array.isArray(report.workloads) ? report.workloads : [];
  for (const canonical of WORKLOADS) {
    const declared = declaredWorkloads.find((w) => w?.id === canonical.id);
    if (!declared || declared.promptTokens !== canonical.promptTokens
      || declared.genSteps !== canonical.genSteps
      || declared.capacityTokens !== canonical.capacityTokens
      || !Array.isArray(declared.promptIds) || declared.promptIds.length === 0) {
      issue(issues, 'workload-size-mismatch', `workloads.${canonical.id}`);
    }
  }
  const declaredWorkloadIds = new Set(declaredWorkloads.map((w) => w?.id));

  const design = isPlainObject(report.design) ? report.design : {};
  if (design.warmups !== 2) {
    issue(issues, 'pilot-warmups-insufficient', 'design.warmups');
  }
  if (design.pilot?.pairs !== 5) {
    issue(issues, 'pilot-pairs-insufficient', 'design.pilot.pairs');
  }
  if (!positiveSafeInteger(design.seed) || design.seed > 0xffffffff) {
    issue(issues, 'order-seed-missing', 'design.seed');
  }
  const confirmationDesign = isPlainObject(design.confirmation) ? design.confirmation : {};
  const preregField = 'design.confirmation.preregistration';
  const frozenMs = typeof verifiedPreregistration?.frozenAt === 'string'
    ? Date.parse(verifiedPreregistration.frozenAt) : NaN;
  const rawPairs = verifiedPreregistration?.plannedPairsPerSession;
  const plannedPairs = positiveSafeInteger(rawPairs) ? rawPairs : null;
  const rawSeed = verifiedPreregistration?.seed;
  const frozenSeed = positiveSafeInteger(rawSeed) && rawSeed <= 0xffffffff ? rawSeed : null;
  if (!isPlainObject(prereg) || !isPlainObject(verifiedPreregistration)
    || plannedPairs === null || !Number.isFinite(frozenMs)) {
    issue(issues, 'preregistration-missing', preregField);
  } else {
    if (frozenSeed === null) {
      issue(issues, 'preregistration-invalid', `${preregField}.seed`);
    } else if (design.seed !== frozenSeed) {
      issue(issues, 'preregistration-invalid', 'design.seed');
    }
    for (const field of ['frozenAt', 'plannedPairsPerSession']) {
      if (prereg[field] !== verifiedPreregistration[field]) {
        issue(issues, 'preregistration-invalid', `${preregField}.${field}`);
      }
    }
  }
  // The frozen floor is validator-enforced, not helper-enforced: a
  // preregistration below five pairs/session can never ground a pass
  // (its bootstrap intervals are degenerate by construction).
  if (plannedPairs !== null && plannedPairs < 5) {
    issue(issues, 'preregistration-invalid', `${preregField}.plannedPairsPerSession`);
  }
  const declaredSessions = Array.isArray(confirmationDesign.sessions)
    ? confirmationDesign.sessions : null;
  const declaredSessionIds = new Set(declaredSessions?.map(s => s?.sessionId));
  if (!declaredSessions || declaredSessions.length !== 2
    || declaredSessions.some((s) => !isPlainObject(s)
      || typeof s.sessionId !== 'string' || s.sessionId === '' || s.fresh !== true)
    || declaredSessionIds.size !== declaredSessions.length) {
    issue(issues, 'confirmation-sessions-invalid', 'design.confirmation.sessions');
  }
  const frozenSessionIds = verifiedPreregistration?.sessionIds;
  if (isPlainObject(verifiedPreregistration)
    && (!Array.isArray(frozenSessionIds) || frozenSessionIds.length !== 2
      || new Set(frozenSessionIds).size !== 2
      || frozenSessionIds.some(id => typeof id !== 'string' || !id || !declaredSessionIds.has(id)))) {
    issue(issues, 'preregistration-invalid', `${preregField}.sessionIds`);
  }

  const runs = Array.isArray(report.runs) ? report.runs : [];
  const seenRunIds = new Set();
  const seenSourceIds = new Set();
  const seenTuples = new Set();
  const sessionConfirmationPairs = new Map();
  const promptPartitions = new Map();
  let earliestConfirmationMs = null;
  for (let i = 0; i < runs.length; i += 1) {
    const run = isPlainObject(runs[i]) ? runs[i] : {};
    const field = `runs[${i}]`;
    if (!run.runId || seenRunIds.has(run.runId)) {
      issue(issues, 'duplicate-run', field);
    }
    seenRunIds.add(run.runId);
    // Every run is bound to a resolvable raw record with a unique
    // source identity; fresh-ID copies of an exact sample tuple are
    // manufactured evidence, not new samples.
    if (!resolveSha(run.rawRef)) {
      issue(issues, 'evidence-ref-missing', `${field}.rawRef`);
    }
    if (typeof run.sourceRecordId !== 'string' || run.sourceRecordId === '') {
      issue(issues, 'evidence-ref-missing', `${field}.sourceRecordId`);
    } else if (seenSourceIds.has(run.sourceRecordId)) {
      issue(issues, 'duplicate-run', `${field}.sourceRecordId`);
    } else {
      seenSourceIds.add(run.sourceRecordId);
      if (resolveSha(run.rawRef)) {
        const raw = recordsBySha.get(run.rawRef)?.get(run.sourceRecordId);
        if (!raw || raw.sourceRecordId !== run.sourceRecordId) {
          issue(issues, 'evidence-ref-missing', `${field}.sourceRecordId`);
        } else {
          for (const key of RAW_RUN_FIELDS) {
            if (raw[key] !== run[key]) issue(issues, 'evidence-ref-missing', `${field}.${key}`);
          }
        }
      }
    }
    const tuple = [run.sessionId, run.workloadId, run.promptId, run.arm,
      run.e2eMs, run.p95ItlMs, run.startedAt].join('::');
    if (seenTuples.has(tuple)) {
      issue(issues, 'duplicate-run', `${field}.tuple`);
    } else {
      seenTuples.add(tuple);
    }
    if (typeof model.format === 'string' && run.family !== model.format) {
      issue(issues, 'run-family-mismatch-model', field);
    }
    if (!declaredWorkloadIds.has(run.workloadId)) {
      issue(issues, 'workload-mismatch', field);
    }
    if (typeof run.promptId === 'string' && typeof run.partition === 'string') {
      if (!promptPartitions.has(run.promptId)) promptPartitions.set(run.promptId, new Set());
      promptPartitions.get(run.promptId).add(run.partition);
    }
    if (run.partition === 'confirmation') {
      if (!declaredSessionIds.has(run.sessionId)) {
        issue(issues, 'confirmation-session-undeclared', `${field}.sessionId`);
      }
      if (!WORKLOADS.some(w => w.id === run.workloadId)) {
        issue(issues, 'workload-mismatch', `${field}.workloadId`);
      }
      if (!Number.isFinite(run.e2eMs) || !Number.isFinite(run.p95ItlMs)) {
        issue(issues, 'invalid-run', field);
      }
      if (run.arm === 'control' && Number.isFinite(run.p95ItlMs) && run.p95ItlMs <= 0) {
        issue(issues, 'invalid-run', field);
      }
      if (typeof run.startedAt === 'string') {
        const startedMs = Date.parse(run.startedAt);
        if (Number.isFinite(startedMs)) {
          earliestConfirmationMs = earliestConfirmationMs === null
            ? startedMs : Math.min(earliestConfirmationMs, startedMs);
        }
      }
      if (run.synchronized !== true) issue(issues, 'timing-not-synchronized', field);
      if (run.phaseKind !== 'warm') issue(issues, 'pair-phase-invalid', field);
      if (run.instability === true) issue(issues, 'run-instability', field);
      if (run.memoryPressure === true) issue(issues, 'memory-pressure-run', field);
      if (run.thermalState !== 'recorded') issue(issues, 'thermal-not-recorded', field);
      if (run.prefixReuseDisabled !== true) issue(issues, 'prefix-reuse-not-disabled', field);
      if (typeof run.sessionId === 'string' && typeof run.pairId === 'string'
        && typeof run.workloadId === 'string') {
        const sessionWorkloadKey = `${run.sessionId}::${run.workloadId}`;
        if (!sessionConfirmationPairs.has(sessionWorkloadKey)) {
          sessionConfirmationPairs.set(sessionWorkloadKey, new Set());
        }
        sessionConfirmationPairs.get(sessionWorkloadKey).add(run.pairId);
      }
    }
  }

  for (const partitions of promptPartitions.values()) {
    if (partitions.size > 1) {
      issue(issues, 'partition-mixing', 'runs.promptId');
      break;
    }
  }
  if (earliestConfirmationMs !== null && frozenMs >= earliestConfirmationMs) {
    issue(issues, 'preregistration-after-confirmation', `${preregField}.frozenAt`);
  }

  const runsByPair = new Map();
  for (const run of runs) {
    if (!isPlainObject(run) || typeof run.pairId !== 'string') continue;
    if (!runsByPair.has(run.pairId)) runsByPair.set(run.pairId, []);
    runsByPair.get(run.pairId).push(run);
  }
  let crossFamilyPooling = false;
  const patternsBySessionWorkload = new Map();
  for (const pairRuns of runsByPair.values()) {
    const partitions = new Set(pairRuns.map((r) => r.partition));
    if (partitions.size > 1) issue(issues, 'partition-mixing', 'runs.pairId');
    const confirmation = pairRuns.filter((r) => r.partition === 'confirmation');
    if (confirmation.length === 0) continue;
    const splits = confirmation.filter((r) => r.arm === 'split');
    const controlRuns = confirmation.filter((r) => r.arm === 'control');
    if (splits.length !== 1 || controlRuns.length !== 1) {
      issue(issues, 'pair-incomplete', 'runs.pairId');
      continue;
    }
    const [split, control] = [splits[0], controlRuns[0]];
    if (split.family !== control.family) crossFamilyPooling = true;
    if (!samePairIdentity(split, control)) {
      issue(issues, 'pair-incomplete', 'runs.pairId');
    }
    if (split.orderPattern !== control.orderPattern
      || (split.orderPattern !== 'AB' && split.orderPattern !== 'BA')) {
      issue(issues, 'order-unbalanced', 'runs.pairId');
    }
    const splitMs = Date.parse(split.startedAt);
    const controlMs = Date.parse(control.startedAt);
    if (!Number.isFinite(splitMs) || !Number.isFinite(controlMs) || splitMs === controlMs
      || (split.orderPattern === 'AB' && splitMs > controlMs)
      || (split.orderPattern === 'BA' && controlMs > splitMs)) {
      issue(issues, 'invalid-run', 'runs.pairId');
    }
    const key = `${split.sessionId}::${split.workloadId}`;
    if (!patternsBySessionWorkload.has(key)) patternsBySessionWorkload.set(key, []);
    patternsBySessionWorkload.get(key).push({
      startedMs: Math.min(splitMs, controlMs), orderPattern: split.orderPattern,
    });
  }
  if (crossFamilyPooling) {
    issue(issues, 'cross-family-pooling', 'runs');
    issue(issues, 'family-mismatch', 'runs');
  }
  // Pilot screen is counted from run records, never declared scalars:
  // per canonical workload, at least two warmup records and five
  // complete pilot pairs must precede both the freeze and confirmation.
  if (evidenceClass === 'target') {
    const pilotCutoffMs = Math.min(frozenMs, earliestConfirmationMs ?? Infinity);
    const precedesCutoff = (run) => typeof run.startedAt === 'string'
      && Date.parse(run.startedAt) < pilotCutoffMs;
    const warmupsByWorkload = new Map();
    for (const run of runs) {
      if (isPlainObject(run) && run.partition === 'warmup' && typeof run.workloadId === 'string'
        && precedesCutoff(run)) {
        warmupsByWorkload.set(run.workloadId, (warmupsByWorkload.get(run.workloadId) ?? 0) + 1);
      }
    }
    const pilotPairsByWorkload = new Map();
    for (const pairRuns of runsByPair.values()) {
      const pilot = pairRuns.filter((r) => r.partition === 'pilot');
      const pilotSplits = pilot.filter((r) => r.arm === 'split');
      const pilotControls = pilot.filter((r) => r.arm === 'control');
      if (pilot.length === 2 && pilotSplits.length === 1 && pilotControls.length === 1
        && samePairIdentity(pilotSplits[0], pilotControls[0])
        && pilot.every(precedesCutoff)) {
        const id = pilotSplits[0].workloadId;
        pilotPairsByWorkload.set(id, (pilotPairsByWorkload.get(id) ?? 0) + 1);
      }
    }
    for (const canonical of WORKLOADS) {
      if ((warmupsByWorkload.get(canonical.id) ?? 0) < 2) {
        issue(issues, 'pilot-warmups-insufficient', `runs.warmup.${canonical.id}`);
      }
      if ((pilotPairsByWorkload.get(canonical.id) ?? 0) < 5) {
        issue(issues, 'pilot-pairs-insufficient', `runs.pilot.${canonical.id}`);
      }
    }
  }
  // Complete session × workload groups must match the frozen shuffle.
  // An incomplete group cannot establish a decision at an altered sample size.
  // Missing, unparsable or equal startedAt values make chronology unknowable.
  for (const entries of patternsBySessionWorkload.values()) {
    const stamps = entries.map((entry) => entry.startedMs);
    if (stamps.some((ms) => !Number.isFinite(ms))
      || new Set(stamps).size !== stamps.length) {
      issue(issues, 'invalid-run', 'runs.startedAt');
      continue;
    }
    if (frozenSeed === null || entries.length !== plannedPairs) continue;
    const ordered = entries.sort((a, b) => a.startedMs - b.startedMs);
    const expected = expectedOrderSequence(frozenSeed, plannedPairs);
    ordered.forEach((entry, index) => {
      if (entry.orderPattern !== expected[index]) {
        issue(issues, 'order-unbalanced', 'runs.orderPattern');
      }
    });
  }

  const memory = isPlainObject(report.memory) ? report.memory : {};
  const budget = isPlainObject(memory.budget) ? memory.budget : null;
  const shape = memory.shape;
  const kvBytes = isPlainObject(shape) && positiveSafeInteger(memory.slots)
    && [shape.layers, shape.kvHeads, shape.headDim, shape.kvDtypeBytes].every(positiveSafeInteger)
    ? kvCacheBytes(shape, memory.slots) : null;
  const kvExpected = positiveSafeInteger(kvBytes) ? kvBytes : null;
  if (kvExpected === null || !budget || budget.kvBytes !== kvExpected) {
    issue(issues, 'memory-kv-mismatch', 'memory.budget.kvBytes');
  }
  const unknowns = Array.isArray(memory.unknowns) ? memory.unknowns : [];
  // Every budget line: a finite number >= 0, or null with an unknowns
  // reason. KV is recomputed exactly above; staging peak and weights
  // live are not exempt.
  for (const name of UNKNOWN_BUDGET_FIELDS) {
    const explained = unknowns.some((u) => isPlainObject(u) && u.field === name
      && typeof u.reason === 'string' && u.reason !== '');
    const value = budget ? budget[name] : undefined;
    if (value == null) {
      if (!explained) {
        issue(issues, 'memory-unknown-unexplained', `memory.unknowns.${name}`);
      }
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      issue(issues, 'memory-budget-invalid', `memory.budget.${name}`);
    }
  }
  const weightsLive = Number.isFinite(budget?.weightsLiveBytes) && budget.weightsLiveBytes >= 0
    ? budget.weightsLiveBytes : model.fileBytes;
  if ((budget?.wasmMode === 'wasm32' || model.format === 'gguf')
    && typeof weightsLive === 'number' && weightsLive + (kvExpected ?? 0) > WASM32_LIMIT) {
    issue(issues, 'wasm32-addressability', 'memory.budget');
  }

  for (const [name, block] of [
    ['overlapEvidence', report.overlapEvidence],
    ['capacityEvidence', report.capacityEvidence],
    ['offlineEvidence', report.offlineEvidence],
  ]) {
    if (block !== undefined && !refsResolvable(block)) {
      issue(issues, 'evidence-ref-missing', name);
    }
    if (isPlainObject(block) && block.fusedBlockRef !== undefined
      && !resolveSha(block.fusedBlockRef)) {
      issue(issues, 'evidence-ref-missing', `${name}.fusedBlockRef`);
    }
  }

  const targetEvidence = evidenceClass === 'target' && hostClass === 'target-265u';
  // All structural/evidence issues (underfill included) are computed before
  // any verdict. Check every cell of the frozen cohort, including empty ones.
  if (targetEvidence && plannedPairs !== null) {
    for (const sessionId of declaredSessionIds) {
      for (const canonical of WORKLOADS) {
        const count = sessionConfirmationPairs.get(`${sessionId}::${canonical.id}`)?.size ?? 0;
        if (count < plannedPairs) {
          issue(issues, 'confirmation-underfilled', preregField);
        } else if (count > plannedPairs) {
          issue(issues, 'confirmation-overfilled', preregField);
        }
      }
    }
  }
  const prerequisitesPass = targetEvidence && correctnessValid && issues.length === 0;
  const attributionComplete = cuts !== null && cuts.length > 0
    && attributedEngines.size >= 2
    && [...attributedEngines].every((engine) => telemetryByEngine.has(engine) && physicalByEngine.has(engine))
    && hasHeadAttributed && correlationRefs.size === 1;

  if (prerequisitesPass && attributionComplete) {
    computedVerdicts.heterogeneous = 'PASS';
    if (hasIgpuSubstantive && hasNpuSubstantive) {
      computedVerdicts.igpuNpu = 'PASS';
    }
  }

  const overlapBlock = isPlainObject(report.overlapEvidence) ? report.overlapEvidence : null;
  if (overlapBlock && prerequisitesPass && attributionComplete
    && overlapBlock.parallelProjectionsExecuted === true
    && overlapBlock.joinsMeasured === true
    && overlapBlock.commonCompletion === true
    && resolveSha(overlapBlock.fusedBlockRef)
    && refsResolvable(overlapBlock)) {
    computedVerdicts.overlap = 'PASS';
  }
  const capacityBlock = isPlainObject(report.capacityEvidence) ? report.capacityEvidence : null;
  if (capacityBlock && prerequisitesPass
    && capacityBlock.completedOnSplit === true
    && capacityBlock.bestSingleCompleted === false
    && capacityBlock.matchedPrecisionModelContext === true
    && Number.isFinite(capacityBlock.achievedSpeedTokensPerSec)
    && capacityBlock.achievedSpeedTokensPerSec > 0
    && refsResolvable(capacityBlock)) {
    computedVerdicts.capacity = 'PASS';
  }
  const offlineBlock = isPlainObject(report.offlineEvidence) ? report.offlineEvidence : null;
  if (offlineBlock && prerequisitesPass
    && OFFLINE_SEQUENCE_FIELDS.every((name) => offlineBlock[name] === true)
    && refsResolvable(offlineBlock)) {
    computedVerdicts.offline = 'PASS';
  }

  if (targetEvidence && plannedPairs !== null) {
    computedVerdicts.benefit = 'INCONCLUSIVE';
    // Instability and pressure are prespecified outcomes, not exclusions.
    // Other invalidating issues prevent a decision from this confirmation.
    if (issues.every(i => i.code === 'run-instability' || i.code === 'memory-pressure-run')) {
      let combined;
      try {
        combined = analyzePairs(runs, {
          seed: frozenSeed,
          bootstraps: PRACTICAL_RULE.bootstrapResamples,
        }).combined;
      } catch {
        // A rejected analysis cannot support a decision.
      }
      if (combined === 'pass' && prerequisitesPass && attributionComplete) {
        computedVerdicts.benefit = 'PASS';
      } else if (combined === 'fail') {
        computedVerdicts.benefit = 'FAIL';
      }
    }
  }

  const declared = isPlainObject(report.verdictsClaimed) ? report.verdictsClaimed : {};
  for (const [key, value] of Object.entries(declared)) {
    if (value !== 'PASS' || computedVerdicts[key] === 'PASS') continue;
    if (evidenceClass === 'simulated') issue(issues, 'pass-claim-on-simulated', `verdictsClaimed.${key}`);
    if (hostClass !== 'target-265u') issue(issues, 'pass-claim-off-target', `verdictsClaimed.${key}`);
    issue(issues, 'pass-claim-unsupported', `verdictsClaimed.${key}`);
  }

  // Final invariant, after claim handling: any remaining issue (claim or
  // otherwise) demotes every computed PASS to INCONCLUSIVE. Explicit FAIL,
  // BLOCKED and UNKNOWN verdicts are preserved as computed.
  if (issues.length > 0) {
    for (const key of Object.keys(computedVerdicts)) {
      if (computedVerdicts[key] === 'PASS') computedVerdicts[key] = 'INCONCLUSIVE';
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    computedVerdicts,
    evidenceClass,
    hostClass,
  };
}
