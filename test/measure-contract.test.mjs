import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  SCHEMA, WORKLOADS, kvCacheBytes,
  validateMeasureReport as validateRaw,
} from '../tools/measure/contract.mjs';
import {expectedOrderSequence, preregisterSampleSize} from '../tools/measure/analysis.mjs';
import {configurationSha256} from '../tools/measure/evidence.mjs';

const sha = (c) => c.repeat(64);
const PREREG_PATH = 'design/preregistration.json';
const FREEZE_PATH = 'freeze/tolerances.json';
const extraSha = n => n.toString(16).padStart(64, '0');
const CHECK_REFS = {cutIntermediate: extraSha(1), kvSuffix: extraSha(2), logits: extraSha(3),
  fullBlock: extraSha(4), greedyNextToken: sha('c')};
const OVERLAP_REF = extraSha(5);
const FUSED_REF = extraSha(6);
const CAPACITY_REF = extraSha(7);
const OFFLINE_REF = extraSha(8);
const FROZEN_PLAN = {frozenAt: '2026-12-13T01:30:00.000Z', plannedPairsPerSession: 12,
  seed: 20261213, sessionIds: ['sess-a', 'sess-b']};

// In-memory cases exercise report rules with matching collector records.
// CLI cases verify independent on-disk bytes and test forgery and tampering.
function validateMeasureReport(report, preregistration = FROZEN_PLAN, collectorOps = fixtureOps(), editArtifacts = () => {}) {
  const records = new Map(report.runs.map(run => [run.sourceRecordId, {...run}]));
  const artifacts = fixtureArtifacts(report.host);
  editArtifacts(artifacts);
  const verifyFile = (relPath) => {
    const entry = report.provenance.rawRefs.find((ref) => ref.path === relPath);
    return entry ? {sha256: entry.sha256, bytes: entry.bytes,
      records: relPath === 'raw/run-1.ndjson' ? records : relPath.startsWith('raw/ops-')
        ? new Map(attributionRecords(entry.sha256, collectorOps, report.host)
          .map(record => [record.sourceRecordId, record]))
        : null,
      artifact: relPath === PREREG_PATH ? preregistration : artifacts.get(entry.sha256)} : null;
  };
  return validateRaw(report, {verifyFile});
}

const OP_REFS = {
  'blocks-0-10': sha('1'), 'blocks-0-10-trace': sha('2'),
  'blocks-11-27': sha('2'), head: sha('3'), tokenize: sha('4'),
};

function op(id, kind, requested, observed, evidenceKind, extra = {}) {
  return {id, stage: 'prefill', kind, substantive: true, requestedEngine: requested,
    observedEngine: observed, evidence: {kind: evidenceKind, refId: OP_REFS[id],
      sourceRecordId: `collector-${id}`},
    correlationRef: 'answer-run-1',
    layers: [0, 10], synchronized: true, ...extra};
}

function fixtureOps() {
  return [
    op('blocks-0-10', 'matmul', 'npu', 'npu', 'graph-device-telemetry'),
    op('blocks-11-27', 'matmul', 'igpu', 'igpu', 'backend-counter', {layers: [11, 27]}),
    op('head', 'head-projection', 'igpu', 'igpu', 'buffer-assignment',
      {stage: 'head', layers: [28, 28]}),
    op('blocks-0-10-trace', 'matmul', 'npu', 'npu', 'trace'),
    op('tokenize', 'tokenize', 'cpu', 'cpu', 'trace', {substantive: false}),
  ];
}

function attributionRecords(sha256, ops = fixtureOps(), host = TARGET_FIXTURE_HOST) {
  const context = fixtureDeviceContext(host);
  return ops.filter(op => op.evidence.refId === sha256).map(op => {
    const {id, kind, stage, observedEngine, correlationRef, layers, evidence} = op;
    return {recordType: 'op-attribution', sourceRecordId: evidence.sourceRecordId,
      opId: id, opKind: kind, stage, observedEngine, correlationRef, layers,
      evidenceKind: evidence.kind, ...context,
      ...(evidence.kind === 'backend-counter' ? {counterDelta: 12} : {}),
      ...(evidence.kind === 'trace' ? {activeDurationNs: 1400} : {})};
  });
}

const TARGET_FIXTURE_HOST = {class: 'target-265u', id: 'fixture-target', label: 'Core Ultra 7 265U acceptance laptop'};

function baseReport() {
  return {
    schema: SCHEMA,
    evidenceClass: 'simulated',
    host: {class: 'sisyphus', id: 'fixture-mechanics', label: 'mechanics host, not the acceptance laptop'},
    git: {sha: '9ddfd9b46bc39eac748e0cd1540785e589e7b909', buildHash: 'unknown'},
    browser: {name: 'chromium', version: '0', crossOriginIsolated: false},
    provenance: {recordedAt: '2026-12-13T00:00:00.000Z', collector: 'measure-contract-test',
      rawRefs: [
        {path: 'raw/run-1.ndjson', sha256: sha('a'), bytes: 1234},
        {path: 'raw/ops-blocks-0-10.ndjson', sha256: sha('1'), bytes: 101},
        {path: 'raw/ops-blocks-11-27.ndjson', sha256: sha('2'), bytes: 102},
        {path: 'raw/ops-head.ndjson', sha256: sha('3'), bytes: 103},
        {path: 'raw/ops-tokenize.ndjson', sha256: sha('4'), bytes: 104},
        {path: 'raw/ctl-disabled-positive.json', sha256: sha('5'), bytes: 105},
        {path: 'raw/ctl-disabled-zero.json', sha256: sha('6'), bytes: 106},
        {path: 'raw/ctl-fallback.json', sha256: sha('7'), bytes: 107},
        {path: 'raw/ctl-corrupt.json', sha256: sha('8'), bytes: 108},
        {path: 'raw/canary-cut.json', sha256: sha('9'), bytes: 109},
        {path: 'raw/canary-kv.json', sha256: sha('0'), bytes: 110},
        {path: 'raw/canary-head.json', sha256: sha('d'), bytes: 111},
        {path: FREEZE_PATH, sha256: sha('f'), bytes: 112},
        {path: PREREG_PATH, sha256: sha('e'), bytes: 113},
        {path: 'raw/ref-logits.json', sha256: sha('b'), bytes: 114},
        {path: 'raw/check-greedy.json', sha256: sha('c'), bytes: 201},
        {path: 'raw/check-cut.json', sha256: CHECK_REFS.cutIntermediate, bytes: 202},
        {path: 'raw/check-kv.json', sha256: CHECK_REFS.kvSuffix, bytes: 203},
        {path: 'raw/check-logits.json', sha256: CHECK_REFS.logits, bytes: 204},
        {path: 'raw/check-fullblock.json', sha256: CHECK_REFS.fullBlock, bytes: 205},
        {path: 'raw/parallel.json', sha256: OVERLAP_REF, bytes: 206},
        {path: 'raw/fused.json', sha256: FUSED_REF, bytes: 207},
        {path: 'raw/capacity.json', sha256: CAPACITY_REF, bytes: 208},
        {path: 'raw/offline.json', sha256: OFFLINE_REF, bytes: 209},
      ]},
    model: {id: 'k2-horizon-0.9b-int4-onnx', format: 'onnx', fileSha256: sha('b'),
      fileBytes: 753487285, tokenizerId: 'k2-horizon', tokenizerSha256: sha('c'),
      precision: {weights: 'INT4', compute: 'FP16', kv: 'FP16'},
      contextTokens: 1024, batchSize: 1, threads: 4},
    placement: {cuts: [{afterLayer: 10, layers: [0, 27]}],
      cacheIdentityFields: ['device', 'entryId', 'placementPolicy', 'layerCount', 'loadOptions']},
    ops: fixtureOps(),
    controls: {
      disabledEngine: {status: 'executed', positiveRefId: sha('5'), zeroedRefId: sha('6')},
      forcedFallback: {status: 'executed', refId: sha('7')},
      corruptedInput: {status: 'detected', refId: sha('8')},
      canaries: {
        cutHiddenStatePerturbation: {status: 'detected', refId: sha('9')},
        kvSuffixCorruption: {status: 'detected', refId: sha('0')},
        headInputCorruption: {status: 'detected', refId: sha('d')},
      },
    },
    correctness: {
      status: 'pass',
      reference: {id: 'float64-independent-reference', independent: true, refId: sha('b')},
      heldOutFirstDeviceAt: '2026-12-13T00:00:00.000Z',
      toleranceFreeze: {
        artifactRef: FREEZE_PATH, sha256: sha('f'),
        frozenAt: '2026-12-12T00:00:00.000Z', inputPromptIds: ['tol-w32x64-0'],
        tolerances: {fp16: {normed: {atol: 0.002, rtol: 0.01},
          projectionKv: {atol: 0.004, rtol: 0.01},
          fullBlock: {atol: 0.003, rtol: 0.01}, cut: {atol: 0.003, rtol: 0.01},
          kv: {atol: 0.002, rtol: 0.01}, logits: {atol: 0.005, rtol: 0.02}}},
        refGrounding: {referenceRunRefs: ['raw/ref-logits.json'], referenceRunSha256s: [sha('b')]},
      },
      checks: {
        cutIntermediate: {status: 'pass', refId: CHECK_REFS.cutIntermediate},
        kvSuffix: {status: 'pass', refId: CHECK_REFS.kvSuffix},
        logits: {status: 'pass', refId: CHECK_REFS.logits},
        fullBlock: {status: 'pass', refId: CHECK_REFS.fullBlock},
        greedyNextToken: {status: 'pass', refId: sha('c'), promptIds: ['corr-0'],
          promptSource: 'tokenizer-reference', exactCount: 1, total: 1}},
    },
    workloads: WORKLOADS.map((w) => ({...w, promptIds: [`pilot-${w.id}-0`, `confirmation-${w.id}-0`]})),
    design: {
      seed: 20261213, warmups: 2, pilot: {pairs: 5},
      confirmation: {
        arms: {
          split: {id: 'npu-igpu', runtime: 'webnn', engines: ['npu', 'igpu'], limits: {allocationBytes: null}},
          control: {id: 'igpu-unsplit', engine: 'igpu', runtime: 'webnn', limits: {allocationBytes: null}},
        },
        sessions: [{sessionId: 'sess-a', fresh: true}, {sessionId: 'sess-b', fresh: true}],
        preregistration: {artifactRef: PREREG_PATH, sha256: sha('e'),
          frozenAt: FROZEN_PLAN.frozenAt, plannedPairsPerSession: FROZEN_PLAN.plannedPairsPerSession},
      },
    },
    memory: {
      shape: {layers: 28, kvHeads: 8, headDim: 64, kvDtypeBytes: 2}, slots: 4096,
      budget: {weightsLiveBytes: 753487285, stagingPeakBytes: 0, kvBytes: 234881024,
        scratchBytes: null, jsHeapBytes: null, wasmAddressSpaceBytes: null,
        wasmMode: 'unknown', driverBytes: null, osHeadroomBytes: null},
      unknowns: [
        {field: 'scratchBytes', reason: 'runtime does not expose scratch allocations'},
        {field: 'jsHeapBytes', reason: 'not recorded in this run'},
        {field: 'wasmAddressSpaceBytes', reason: 'not recorded in this run'},
        {field: 'driverBytes', reason: 'browser does not expose driver allocations'},
        {field: 'osHeadroomBytes', reason: 'OS-level accounting not exposed to the page'},
      ],
      observed: {peakRssBytes: null, steadyRssBytes: null, source: 'unavailable'},
    },
    runs: [],
    verdictsClaimed: {heterogeneous: 'UNKNOWN', igpuNpu: 'UNKNOWN', overlap: 'UNKNOWN',
      benefit: 'UNKNOWN', capacity: 'UNKNOWN', offline: 'UNKNOWN'},
  };
}

function setCapacityConfiguration(arm, engines) {
  const {arms, placement, model} = comparisonSettings();
  const split = arm.outcome === 'completed';
  const modelSettings = {batchSize: model.batchSize, threads: model.threads};
  arm.configuration = split ? {...arms.split, placement, engines, modelSettings}
    : {...arms.control, engines, modelSettings};
  return rehashCapacityConfiguration(arm);
}

function rehashCapacityConfiguration(arm) {
  const {modelId, modelSha256, modelBytes, contextTokens, workloadRef, precision, configuration} = arm;
  arm.configurationSha256 = configurationSha256({
    modelId, modelSha256, modelBytes, contextTokens, workloadRef, precision, configuration,
  });
  return arm;
}

function fixtureArtifacts(host, freezeSha = sha('f'), referenceSha = sha('b')) {
  const {model, correctness} = baseReport();
  const {artifactRef, sha256, ...freeze} = correctness.toleranceFreeze;
  freeze.refGrounding.referenceRunSha256s = [referenceSha];
  const modelSha256 = model.fileSha256;
  const disabled = {recordType: 'disabled-engine', engine: 'npu', workloadId: 'w32x64',
    promptId: 'disabled-engine-prompt'};
  const capacityArm = {modelId: 'k2-horizon-7b', modelSha256: sha('e'),
    contextTokens: 4096, modelBytes: 5_592_217_984,
    workloadRef: 'w3968x128', precision: model.precision};
  const artifacts = new Map([
    [sha('5'), {...disabled, enabled: true, substantiveCount: 12, correlationRef: 'answer-run-1'}],
    [sha('6'), {...disabled, enabled: false, substantiveCount: 0, correlationRef: 'disabled-answer',
      hybridLabel: false, outcome: 'correct-single-engine'}],
    [sha('7'), {recordType: 'forced-fallback', forcedOff: true, hybridCounterDelta: 0,
      hybridDisplayed: false, correlationRef: 'fallback-answer'}],
    [sha('8'), {recordType: 'vprobe-negative-control', arm: 'int4corrupt', maxAbs: 0.2, outcome: 'fail'}],
    [sha('9'), {recordType: 'provenance-canary', name: 'cutHiddenStatePerturbation', modelSha256,
      outputChanged: true, referencePredictionMatched: true}],
    [sha('0'), {recordType: 'provenance-canary', name: 'kvSuffixCorruption', modelSha256,
      injectedLayer: 2, detectedLayer: 2, injectedIndex: 13, detectedIndex: 13}],
    [sha('d'), {recordType: 'provenance-canary', name: 'headInputCorruption', modelSha256,
      headMismatchDetected: true}],
    [sha('f'), {...freeze, recordType: 'tolerance-freeze'}],
    [sha('b'), {recordType: 'independent-reference', id: correctness.reference.id, independent: true,
      modelSha256, promptIds: freeze.inputPromptIds, recordedAt: '2026-12-11T00:00:00.000Z'}],
    [OVERLAP_REF, {recordType: 'parallel-projections', comparisonId: 'projection-test', completionPoint: 'readback',
      projections: [{engine: 'npu', startMs: 1, endMs: 3, joinMs: 4},
        {engine: 'igpu', startMs: 2, endMs: 4, joinMs: 5}], completedMs: 6}],
    [FUSED_REF, {recordType: 'fused-block', comparisonId: 'projection-test', completionPoint: 'readback',
      synchronized: true, elapsedMs: 7}],
    [CAPACITY_REF, {recordType: 'capacity-comparison',
      split: setCapacityConfiguration({...capacityArm, outcome: 'completed', tokensPerSec: 42,
        observedSubstantiveEngines: ['igpu', 'npu']}, ['npu', 'igpu']),
      bestSingle: setCapacityConfiguration({...capacityArm, outcome: 'capacity-limited'}, ['igpu'])}],
    [OFFLINE_REF, {recordType: 'offline-sequence', events: [
      'provisioned', 'browserClosed', 'disconnected', 'networkDisabled', 'relaunchedViaEntry',
      'localModelUsed', 'promptAnswered', 'followUpSameConversation', 'stopped', 'freshConversation',
    ], postDisconnectRequests: [{url: '/app', source: 'same-origin-service-worker', required: true}]}],
  ]);
  for (const [name, tap] of Object.entries({cutIntermediate: 'cut', kvSuffix: 'kv', logits: 'logits',
    fullBlock: 'fullBlock', greedyNextToken: null})) {
    const {promptSource, promptIds, exactCount, total} = correctness.checks[name];
    artifacts.set(CHECK_REFS[name], {recordType: 'correctness-check', name, modelSha256,
      referenceId: correctness.reference.id, toleranceSha256: freezeSha, startedAt: correctness.heldOutFirstDeviceAt,
      completedAt: '2026-12-13T00:00:01.000Z',
      ...(tap ? {tap, comparedElements: 32, maxRatio: 0.5} : {promptSource, promptIds, exactCount, total})});
  }
  const context = fixtureDeviceContext(host);
  for (const artifact of artifacts.values()) {
    if (!['tolerance-freeze', 'independent-reference'].includes(artifact.recordType)) {
      Object.assign(artifact, context);
    }
  }
  return artifacts;
}

function fixtureDeviceContext(host) {
  const {model, placement, git, browser, arms} = comparisonSettings();
  const digest = arm => configurationSha256({
    model, git, browser, arm, settings: arms[arm], ...(arm === 'split' ? {placement} : {}),
  });
  return {hostClass: host.class, hostId: host.id,
    splitConfigurationSha256: digest('split'), controlConfigurationSha256: digest('control')};
}

function comparisonSettings() {
  const {model, placement, git, browser, design} = baseReport();
  return {model, placement, git, browser, arms: design.confirmation.arms};
}

function codes(report) {
  return validateMeasureReport(report).issues.map((issue) => issue.code);
}

function makeRuns({sessionId, pairs, ratio, p95Ratio = 1, family = 'onnx', startMinute = 120,
  workloadId = 'w32x64', partition = 'confirmation'}) {
  const runs = [];
  const context = fixtureDeviceContext(TARGET_FIXTURE_HOST);
  const armFields = arm => ({recordType: 'timing-run', hostClass: context.hostClass, hostId: context.hostId,
    ...(partition === 'confirmation' ? {preregistrationSha256: sha('e'),
      configurationSha256: context[`${arm}ConfigurationSha256`]} : {})});
  const {promptTokens, genSteps, capacityTokens} = WORKLOADS.find(w => w.id === workloadId) ?? {};
  const dimensions = {promptTokens, genSteps, capacityTokens};
  const rawFields = {control: {...armFields('control'), ...dimensions},
    split: {...armFields('split'), ...dimensions}};
  const sequence = expectedOrderSequence(20261213, pairs);
  const workloadOffset = Math.max(0, WORKLOADS.findIndex(w => w.id === workloadId)) * pairs;
  for (let i = 0; i < pairs; i += 1) {
    const pairId = `${sessionId}-${partition}-${workloadId}-pair-${i}`;
    const orderPattern = sequence[i];
    const firstMs = Date.UTC(2026, 11, 13, 0, startMinute + workloadOffset + i);
    const firstAt = new Date(firstMs).toISOString();
    const secondAt = new Date(firstMs + 30000).toISOString();
    const r = typeof ratio === 'function' ? ratio(i) : ratio;
    runs.push(
      {...rawFields.control, runId: `${pairId}-control`, pairId, sessionId, partition,
        arm: 'control', family, promptId: `${partition}-${workloadId}-0`, workloadId,
        rawRef: sha('a'), sourceRecordId: `${pairId}-control-src`,
        orderPattern, phaseKind: 'warm', synchronized: true, e2eMs: 1000,
        p95ItlMs: 50, ttftMs: 100, startedAt: orderPattern === 'AB' ? secondAt : firstAt,
        instability: false, memoryPressure: false,
        thermalState: 'recorded', prefixReuseDisabled: true},
      {...rawFields.split, runId: `${pairId}-split`, pairId, sessionId, partition,
        arm: 'split', family, promptId: `${partition}-${workloadId}-0`, workloadId,
        rawRef: sha('a'), sourceRecordId: `${pairId}-split-src`,
        orderPattern, phaseKind: 'warm', synchronized: true, e2eMs: 1000 * r,
        p95ItlMs: 50 * p95Ratio, ttftMs: 90, startedAt: orderPattern === 'AB' ? firstAt : secondAt,
        instability: false, memoryPressure: false, thermalState: 'recorded', prefixReuseDisabled: true},
    );
  }
  return runs;
}

function targetReport(runs) {
  const report = baseReport();
  report.evidenceClass = 'target';
  report.host = {...TARGET_FIXTURE_HOST};
  report.runs = runs;
  report.design.pilot.pairs = 5;
  return report;
}

test('a complete simulated mechanics report is structurally valid but every verdict stays BLOCKED', () => {
  const result = validateMeasureReport(baseReport());
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.deepEqual(result.computedVerdicts,
    {heterogeneous: 'BLOCKED', igpuNpu: 'BLOCKED', overlap: 'BLOCKED', benefit: 'BLOCKED',
      capacity: 'BLOCKED', offline: 'BLOCKED'});
});

test('claiming PASS on simulated evidence off-target is invalidating', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('pass-claim-on-simulated'), false);
  assert.equal(clean.includes('pass-claim-off-target'), false);
  const report = baseReport();
  report.verdictsClaimed.benefit = 'PASS';
  const result = validateMeasureReport(report);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.code === 'pass-claim-on-simulated'));
  assert.ok(result.issues.some((i) => i.code === 'pass-claim-off-target'));
  assert.ok(result.issues.some((i) => i.code === 'pass-claim-unsupported'));
});

test('substantive ops need observed-engine evidence; requesting a device is not evidence', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('substantive-attribution-unknown'), false);
  const report = baseReport();
  report.ops[1].observedEngine = 'unknown';
  report.ops[1].evidence = {kind: 'none', refId: null};
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some((i) => i.code === 'substantive-attribution-unknown'));
  assert.notEqual(result.computedVerdicts.heterogeneous, 'PASS');
});

test('tokenize/sample/dispatch on a second engine do not count as substantive model math', () => {
  const report = baseReport();
  report.ops[1] = op('blocks-11-27', 'tokenize', 'igpu', 'igpu', 'trace', {layers: [11, 27]});
  report.ops[2] = op('head', 'sampling', 'igpu', 'igpu', 'trace', {stage: 'head', layers: [28, 28]});
  const found = codes(report);
  assert.ok(found.includes('substantive-misclaim'), JSON.stringify(found));
  assert.ok(found.includes('no-second-engine-substantive-op'));
});

test('missing or undetected negative controls invalidate acceptance', () => {
  const clean = codes(baseReport());
  assert.equal(clean.some((c) => c.startsWith('control-') || c === 'negative-control-undetected'), false);
  const undetected = baseReport();
  undetected.controls.corruptedInput.status = 'undetected';
  assert.ok(codes(undetected).includes('negative-control-undetected'));
  const missing = baseReport();
  delete missing.controls.forcedFallback;
  assert.ok(codes(missing).includes('control-missing'));
  const notRun = baseReport();
  notRun.controls.disabledEngine.status = 'not-run';
  assert.ok(codes(notRun).includes('control-not-executed'));
});

test('tolerances frozen after held-out device runs, or tuned on held-out inputs, invalidate', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('tolerance-freeze-after-device'), false);
  assert.equal(clean.includes('tolerance-input-overlap'), false);
  const late = baseReport();
  late.correctness.toleranceFreeze.frozenAt = '2026-12-14T00:00:00.000Z';
  assert.ok(codes(late).includes('tolerance-freeze-after-device'));
  const leak = baseReport();
  leak.correctness.toleranceFreeze.inputPromptIds = ['corr-0'];
  assert.ok(codes(leak).includes('tolerance-input-overlap'));
  const dependent = baseReport();
  dependent.correctness.reference.independent = false;
  assert.ok(codes(dependent).includes('reference-not-independent'));
});

test('workloads must be the exact contract sizes', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('workload-size-mismatch'), false);
  const report = baseReport();
  report.workloads[2].promptTokens = 4000;
  assert.ok(codes(report).includes('workload-size-mismatch'));
});

test('model and tokenizer hashes are required provenance', () => {
  const report = baseReport();
  report.model.fileSha256 = 'unknown';
  assert.ok(codes(report).includes('model-hash-missing'));
  const report2 = baseReport();
  report2.model.tokenizerSha256 = 'unknown';
  assert.ok(codes(report2).includes('tokenizer-hash-missing'));
});

test('pilot needs two warmups and five pairs; confirmation needs the preregistration', () => {
  const warm = baseReport();
  warm.design.warmups = 1;
  assert.ok(codes(warm).includes('pilot-warmups-insufficient'));
  const pairs = baseReport();
  pairs.design.pilot.pairs = 4;
  assert.ok(codes(pairs).includes('pilot-pairs-insufficient'));
  const noPrereg = baseReport();
  delete noPrereg.design.confirmation.preregistration;
  assert.ok(codes(noPrereg).includes('preregistration-missing'));
  const reused = baseReport();
  reused.design.confirmation.sessions[1].sessionId = 'sess-a';
  assert.ok(codes(reused).includes('confirmation-sessions-invalid'));
  const stale = baseReport();
  stale.design.confirmation.sessions[1].fresh = false;
  assert.ok(codes(stale).includes('confirmation-sessions-invalid'));
});

test('paired runs need balanced seeded AB/BA order, warm synchronized timing, one family', () => {
  const runs = winRuns();
  const clean = codes(targetReport(runs));
  assert.equal(clean.includes('order-unbalanced'), false, JSON.stringify(clean));
  assert.equal(clean.includes('cross-family-pooling'), false);

  const unbalanced = targetReport(structuredClone(runs));
  for (const run of unbalanced.runs) run.orderPattern = 'AB';
  assert.ok(codes(unbalanced).includes('order-unbalanced'));

  const unseeded = targetReport(structuredClone(runs));
  delete unseeded.design.seed;
  assert.ok(codes(unseeded).includes('order-seed-missing'));

  const unsynced = targetReport(structuredClone(runs));
  unsynced.runs.find((run) => run.partition === 'confirmation').synchronized = false;
  assert.ok(codes(unsynced).includes('timing-not-synchronized'));

  const cold = targetReport(structuredClone(runs));
  cold.runs.find((run) => run.partition === 'confirmation').phaseKind = 'cold';
  assert.ok(codes(cold).includes('pair-phase-invalid'));

  const pooled = targetReport(structuredClone(runs));
  pooled.runs.find((run) => run.partition === 'confirmation').family = 'gguf';
  assert.ok(codes(pooled).includes('cross-family-pooling'));
});

test('a target report with a clear paired win computes benefit PASS; a crossing interval does not', () => {
  const runs = winRuns();
  const win = validateMeasureReport(targetReport(runs));
  assert.equal(win.computedVerdicts.benefit, 'PASS', JSON.stringify(win.issues));
  assert.equal(win.computedVerdicts.heterogeneous, 'PASS');
  assert.equal(win.computedVerdicts.igpuNpu, 'PASS');

  const noisy = [...makeRuns({sessionId: 'sess-a', pairs: 12, ratio: (i) => (i % 2 ? 1.05 : 0.7), startMinute: 120}),
    ...makeRuns({sessionId: 'sess-b', pairs: 12, ratio: (i) => (i % 2 ? 1.05 : 0.7), startMinute: 180})];
  const report = targetReport(noisy);
  report.verdictsClaimed.benefit = 'PASS';
  const result = validateMeasureReport(report);
  assert.equal(result.computedVerdicts.benefit, 'INCONCLUSIVE');
  assert.ok(result.issues.some((i) => i.code === 'pass-claim-unsupported'));
});

test('KV budget recomputes exactly and unknown budget lines need reasons', () => {
  assert.equal(kvCacheBytes({layers: 28, kvHeads: 8, headDim: 64, kvDtypeBytes: 2}, 4096), 234881024);
  assert.equal(kvCacheBytes({layers: 28, kvHeads: 8, headDim: 64, kvDtypeBytes: 2}, 1024), 58720256);
  const wrong = baseReport();
  wrong.memory.budget.kvBytes = 58720256;
  assert.ok(codes(wrong).includes('memory-kv-mismatch'));
  const unexplained = baseReport();
  unexplained.memory.unknowns = unexplained.memory.unknowns.filter((u) => u.field !== 'driverBytes');
  assert.ok(codes(unexplained).includes('memory-unknown-unexplained'));
});

test('a 7B GGUF cannot fit one WASM32 address space', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('wasm32-addressability'), false);
  const report = baseReport();
  report.model.format = 'gguf';
  report.model.fileBytes = 5592217984;
  report.memory.budget.wasmMode = 'wasm32';
  report.memory.budget.weightsLiveBytes = 5592217984;
  assert.ok(codes(report).includes('wasm32-addressability'));
});

test('canaries and the disabled-engine positive/zero pair are mandatory controls', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('canary-undetected'), false);
  assert.equal(clean.includes('canary-missing'), false);
  const canary = baseReport();
  canary.controls.canaries.kvSuffixCorruption = 'undetected';
  assert.ok(codes(canary).includes('canary-undetected'));
  const noCanaries = baseReport();
  delete noCanaries.controls.canaries;
  assert.ok(codes(noCanaries).includes('canary-missing'));
  const noPositive = baseReport();
  delete noPositive.controls.disabledEngine.positiveRefId;
  assert.ok(codes(noPositive).includes('control-not-executed'));
});

test('logits/full-block tolerances without held-out reference grounding are refused', () => {
  const clean = codes(baseReport());
  assert.equal(clean.includes('tolerance-ungrounded'), false);
  const invented = baseReport();
  delete invented.correctness.toleranceFreeze.refGrounding;
  assert.ok(codes(invented).includes('tolerance-ungrounded'));
  const grounded = baseReport();
  grounded.correctness.toleranceFreeze.refGrounding = {
    referenceRunRefs: ['raw/ref-logits.json'], referenceRunSha256s: [sha('b')],
  };
  assert.equal(codes(grounded).includes('tolerance-ungrounded'), false);
  const empty = baseReport();
  empty.correctness.toleranceFreeze = {};
  assert.ok(codes(empty).includes('tolerance-ungrounded'));
});

test('serial placement alone never passes overlap; cache identity fields are required with cuts', () => {
  const report = targetReport(makeRuns({sessionId: 'sess-a', pairs: 6, ratio: 0.8, startMinute: 120}));
  report.verdictsClaimed.overlap = 'PASS';
  const result = validateMeasureReport(report);
  assert.notEqual(result.computedVerdicts.overlap, 'PASS');
  assert.ok(result.issues.some((i) => i.code === 'pass-claim-unsupported'));
  const noCache = baseReport();
  delete noCache.placement.cacheIdentityFields;
  assert.ok(codes(noCache).includes('cache-identity-missing'));
});

test('confirmation runs must disable prefix reuse and record thermal state', () => {
  const runs = makeRuns({sessionId: 'sess-a', pairs: 6, ratio: 0.8, startMinute: 120});
  const clean = codes(targetReport(runs));
  assert.equal(clean.includes('prefix-reuse-not-disabled'), false);
  assert.equal(clean.includes('thermal-not-recorded'), false);
  const reused = targetReport(structuredClone(runs));
  reused.runs[0].prefixReuseDisabled = false;
  assert.ok(codes(reused).includes('prefix-reuse-not-disabled'));
  const unrecorded = targetReport(structuredClone(runs));
  delete unrecorded.runs[0].thermalState;
  assert.ok(codes(unrecorded).includes('thermal-not-recorded'));
});

test('heterogeneous PASS needs correlated telemetry plus physical counters, not one evidence kind', () => {
  const runs = winRuns();
  assert.equal(validateMeasureReport(targetReport(runs)).computedVerdicts.heterogeneous, 'PASS');

  const uncorrelated = targetReport(runs);
  delete uncorrelated.ops[1].correlationRef;
  const uncorrResult = validateMeasureReport(uncorrelated);
  assert.ok(uncorrResult.issues.some((i) => i.code === 'attribution-uncorrelated'));
  assert.notEqual(uncorrResult.computedVerdicts.heterogeneous, 'PASS');

  const telemetryOnly = targetReport(runs);
  for (const op of telemetryOnly.ops.filter(op => op.substantive)) {
    op.evidence.kind = 'graph-device-telemetry';
  }
  const telemResult = validateMeasureReport(telemetryOnly, FROZEN_PLAN, telemetryOnly.ops);
  assert.ok(telemResult.issues.some((i) => i.code === 'attribution-evidence-incomplete'));
  assert.notEqual(telemResult.computedVerdicts.heterogeneous, 'PASS');
});

test('optional verdict evidence needs resolvable raw refs, not self-certified booleans', () => {
  const flags = {parallelProjectionsExecuted: true, joinsMeasured: true, commonCompletion: true};
  const valid = targetReport(winRuns());
  valid.overlapEvidence = {...flags, fusedBlockRef: FUSED_REF, rawRefs: [OVERLAP_REF]};
  assert.equal(validateMeasureReport(valid).computedVerdicts.overlap, 'PASS');

  const bogus = targetReport(makeRuns({sessionId: 'sess-a', pairs: 6, ratio: 0.8, startMinute: 120}));
  bogus.overlapEvidence = {...flags, fusedBlockRef: 'deadbeef'.repeat(8), rawRefs: ['deadbeef'.repeat(8)]};
  bogus.verdictsClaimed.overlap = 'PASS';
  const bogusResult = validateMeasureReport(bogus);
  assert.notEqual(bogusResult.computedVerdicts.overlap, 'PASS');
  assert.ok(bogusResult.issues.some((i) => i.code === 'evidence-ref-missing'));

  const capacity = targetReport(makeRuns({sessionId: 'sess-a', pairs: 6, ratio: 0.8, startMinute: 120}));
  capacity.capacityEvidence = {modelId: 'k2-horizon-7b', contextTokens: 4096,
    completedOnSplit: true, bestSingleCompleted: false, matchedPrecisionModelContext: true,
    achievedSpeedTokensPerSec: 42, rawRefs: ['deadbeef'.repeat(8)]};
  capacity.verdictsClaimed.capacity = 'PASS';
  const capResult = validateMeasureReport(capacity);
  assert.notEqual(capResult.computedVerdicts.capacity, 'PASS');
  assert.ok(capResult.issues.some((i) => i.code === 'evidence-ref-missing'));
});

test('underfilled confirmation cannot pass benefit even with a clear win', () => {
  const runs = [...makeRuns({sessionId: 'sess-a', pairs: 6, ratio: 0.8, startMinute: 120}),
    ...makeRuns({sessionId: 'sess-b', pairs: 6, ratio: 0.8, startMinute: 180})];
  assert.equal(validateMeasureReport(targetReport(runs)).computedVerdicts.benefit, 'INCONCLUSIVE');
});

test('mechanics fixture prompts cannot support greedy-token correctness', () => {
  const runs = winRuns();
  const report = targetReport(runs);
  report.correctness.checks.greedyNextToken.promptSource = 'fixture';
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some((i) => i.code === 'correctness-fixture-prompts'));
  assert.notEqual(result.computedVerdicts.heterogeneous, 'PASS');
});

function realify(report, dir, plan = FROZEN_PLAN) {
  const remap = new Map();
  const save = (entry, content) => {
    const full = join(dir, entry.path);
    mkdirSync(dirname(full), {recursive: true});
    writeFileSync(full, content);
    const fresh = createHash('sha256').update(content).digest('hex');
    remap.set(entry.sha256, fresh);
    entry.sha256 = fresh;
    entry.bytes = Buffer.byteLength(content);
    return fresh;
  };
  const saveJson = (path, artifact) => save(report.provenance.rawRefs.find(ref => ref.path === path),
    `${JSON.stringify(artifact)}\n`);
  const planSha = saveJson(PREREG_PATH, plan);
  const referenceSha = saveJson('raw/ref-logits.json', fixtureArtifacts(report.host).get(sha('b')));
  const freezeSha = saveJson(FREEZE_PATH, fixtureArtifacts(report.host, undefined, referenceSha).get(sha('f')));
  const artifacts = fixtureArtifacts(report.host, freezeSha, referenceSha);
  for (const entry of report.provenance.rawRefs) {
    if ([PREREG_PATH, FREEZE_PATH, 'raw/ref-logits.json'].includes(entry.path)) continue;
    const content = entry.path === 'raw/run-1.ndjson'
      ? report.runs.map(({rawRef, runId, ...record}) => {
        if (record.partition === 'confirmation') record.preregistrationSha256 = planSha;
        return `${JSON.stringify(record)}\n`;
      }).join('') || '\n'
      : entry.path.startsWith('raw/ops-')
        ? attributionRecords(entry.sha256, undefined, report.host).map(record => `${JSON.stringify(record)}\n`).join('')
        : `${JSON.stringify(artifacts.get(entry.sha256))}\n`;
    save(entry, content);
  }
  const swap = (value) => remap.get(value) ?? value;
  for (const op of report.ops) op.evidence.refId = swap(op.evidence.refId);
  report.controls.disabledEngine.positiveRefId = swap(report.controls.disabledEngine.positiveRefId);
  report.controls.disabledEngine.zeroedRefId = swap(report.controls.disabledEngine.zeroedRefId);
  report.controls.forcedFallback.refId = swap(report.controls.forcedFallback.refId);
  report.controls.corruptedInput.refId = swap(report.controls.corruptedInput.refId);
  for (const entry of Object.values(report.controls.canaries)) entry.refId = swap(entry.refId);
  report.correctness.toleranceFreeze.sha256 = swap(report.correctness.toleranceFreeze.sha256);
  report.correctness.toleranceFreeze.refGrounding.referenceRunSha256s =
    report.correctness.toleranceFreeze.refGrounding.referenceRunSha256s.map(swap);
  report.design.confirmation.preregistration.sha256 =
    swap(report.design.confirmation.preregistration.sha256);
  for (const entry of Object.values(report.correctness.checks)) {
    if (entry !== null && typeof entry === 'object') entry.refId = swap(entry.refId);
  }
  report.correctness.reference.refId = swap(report.correctness.reference.refId);
  for (const run of report.runs) {
    run.rawRef = swap(run.rawRef);
    if (run.partition === 'confirmation') run.preregistrationSha256 = planSha;
  }
  for (const block of [report.overlapEvidence, report.offlineEvidence, report.capacityEvidence]) {
    if (!block) continue;
    block.rawRefs = block.rawRefs.map(swap);
    if (block.fusedBlockRef) block.fusedBlockRef = swap(block.fusedBlockRef);
  }
  return report;
}

test('seventh F7: CLI accepts a six-cell plan at the recommended sample size', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-large-plan-'));
  try {
    const pairs = preregisterSampleSize([-30, -15, 0, 15, 30]).nPairs;
    assert.equal(pairs, 87);
    const runs = winRuns().filter(run => run.partition !== 'confirmation');
    for (const [sessionId, startMinute] of [['sess-a', 120], ['sess-b', 420]]) {
      for (const {id: workloadId} of WORKLOADS) {
        runs.push(...makeRuns({sessionId, startMinute, workloadId, pairs, ratio: 0.8}));
      }
    }
    const report = targetReport(runs);
    report.design.confirmation.preregistration.plannedPairsPerSession = pairs;
    const plan = {...FROZEN_PLAN, plannedPairsPerSession: pairs, schedule: fixtureSchedule(runs)};
    const reportPath = join(dir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(realify(report, dir, plan)));
    assert.ok(report.provenance.rawRefs.find(ref => ref.path === PREREG_PATH).bytes > 65536);
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const result = spawnSync(process.execPath, [cli, reportPath], {encoding: 'utf8', timeout: 5000});
    assert.equal(result.status, 0, result.stdout.slice(0, 700) || result.stderr);
    assert.equal(JSON.parse(result.stdout).computedVerdicts.benefit, 'PASS');
    const exhausted = spawnSync(process.execPath, [cli, reportPath], {
      encoding: 'utf8', timeout: 5000, env: {...process.env, TABRUN_MEASURE_ARTIFACT_BYTES: '65536'},
    });
    assert.equal(exhausted.status, 2);
    const rejected = JSON.parse(exhausted.stdout);
    assert.ok(rejected.issues.some(issue => issue.code === 'preregistration-missing'));
    assert.equal(Object.values(rejected.computedVerdicts).filter(verdict => verdict === 'PASS').length, 0);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('seventh F9: refreezing either arm does not transfer old correctness evidence', () => {
  assert.equal(validateMeasureReport(targetReport(winRuns())).computedVerdicts.benefit, 'PASS');
  for (const arm of ['split', 'control']) {
    const report = targetReport(winRuns());
    if (arm === 'split') report.placement.cuts[0].afterLayer += 1;
    else report.design.confirmation.arms.control.engine = 'cpu';
    const {model, git, browser, placement} = report;
    const arms = report.design.confirmation.arms;
    const plan = {...FROZEN_PLAN, comparison: {model, git, browser, placement, arms}};
    for (const row of report.runs.filter(r => r.partition === 'confirmation' && r.arm === arm)) {
      row.configurationSha256 = configurationSha256({
        model, git, browser, arm, settings: arms[arm], ...(arm === 'split' ? {placement} : {}),
      });
    }
    const result = validateMeasureReport(report, plan);
    assert.equal(result.ok, false, arm);
    assert.ok(result.issues.some(i => i.code === 'evidence-record-invalid'
      && i.field === 'correctness.checks.logits.refId'), JSON.stringify(result.issues));
  }
});

test('seventh host binding: a second machine of the same class cannot supply timing or pilot evidence', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  for (const [partition, code] of [
    ['warmup', 'pilot-warmups-insufficient'], ['pilot', 'pilot-pairs-insufficient'],
    ['confirmation', 'invalid-run'],
  ]) {
    const changed = structuredClone(report);
    for (const row of changed.runs.filter(run => run.partition === partition)) {
      row.hostId = 'another-machine-of-the-same-class';
    }
    const result = validateMeasureReport(changed);
    assert.ok(result.issues.some(issue => issue.code === code), partition);
    assert.equal(Object.values(result.computedVerdicts).filter(verdict => verdict === 'PASS').length, 0);
  }
});

test('seventh F10: synchronized confirmation intervals may touch but cannot overlap', () => {
  for (const scenario of ['AB', 'BA', 'next pair', 'next workload', 'next session']) {
    const report = targetReport(winRuns());
    const rows = report.runs.filter(r => r.partition === 'confirmation')
      .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    const boundary = rows.findIndex((next, i) => {
      if (i === 0) return false;
      const prev = rows[i - 1];
      if (scenario === 'next session') return prev.sessionId !== next.sessionId;
      if (prev.sessionId !== next.sessionId) return false;
      if (scenario === 'next workload') return prev.workloadId !== next.workloadId;
      if (prev.workloadId !== next.workloadId) return false;
      if (scenario === 'next pair') return prev.pairId !== next.pairId;
      return prev.pairId === next.pairId && prev.orderPattern === scenario;
    });
    assert.ok(boundary > 0, scenario);
    const [first, second] = rows.slice(boundary - 1, boundary + 1);
    first.e2eMs = Date.parse(second.startedAt) - Date.parse(first.startedAt);
    assert.equal(validateMeasureReport(report).ok, true, scenario);
    first.e2eMs += 0.5;
    const result = validateMeasureReport(report);
    assert.equal(result.ok, false, scenario);
    assert.ok(result.issues.some(i => i.code === 'invalid-run'), scenario);
    assert.equal(Object.values(result.computedVerdicts).filter(v => v === 'PASS').length, 0, scenario);
  }
});

test('validate-report CLI exits 0 for a structurally valid report and 2 for a pass claim it cannot support', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const good = join(dir, 'good.json');
    writeFileSync(good, JSON.stringify(realify(baseReport(), dir)));
    const okRun = spawnSync(process.execPath, [cli, good], {encoding: 'utf8'});
    assert.equal(okRun.status, 0, okRun.stderr);
    assert.equal(JSON.parse(okRun.stdout).computedVerdicts.benefit, 'BLOCKED');

    const bad = baseReport();
    bad.verdictsClaimed.benefit = 'PASS';
    const badPath = join(dir, 'bad.json');
    writeFileSync(badPath, JSON.stringify(bad));
    const badRun = spawnSync(process.execPath, [cli, badPath], {encoding: 'utf8'});
    assert.equal(badRun.status, 2, badRun.stderr);
    assert.ok(JSON.parse(badRun.stdout).issues.some((i) => i.code === 'pass-claim-on-simulated'));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('validate-report CLI verifies real files: matching hashes pass, a tampered file never passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const runs = winRuns();
    const reportPath = join(dir, 'report.json');
    const report = targetReport(runs);
    addOptionalEvidence(report);
    writeFileSync(reportPath, JSON.stringify(realify(report, dir)));
    const runCli = () => spawnSync(process.execPath, [cli, reportPath], {encoding: 'utf8'});
    const good = runCli();
    assert.equal(good.status, 0, good.stderr);
    assert.equal(JSON.parse(good.stdout).computedVerdicts.benefit, 'PASS');
    assert.deepEqual(Object.values(JSON.parse(good.stdout).computedVerdicts), Array(6).fill('PASS'));

    writeFileSync(join(dir, 'raw/ops-head.ndjson'), 'tampered\n');
    const tampered = runCli();
    assert.equal(tampered.status, 2, tampered.stderr);
    const parsed = JSON.parse(tampered.stdout);
    assert.ok(parsed.issues.some((i) => i.code === 'evidence-ref-missing'));
    assert.notEqual(parsed.computedVerdicts.benefit, 'PASS');
    assert.notEqual(parsed.computedVerdicts.heterogeneous, 'PASS');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('collector bytes with fresh valid hashes still reject contradictory and omitted outcomes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-outcomes-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const path = join(dir, 'report.json');
    const report = targetReport(winRuns());
    addOptionalEvidence(report);
    realify(report, dir);
    const runCli = candidate => {
      writeFileSync(path, JSON.stringify(candidate));
      const result = spawnSync(process.execPath, [cli, path], {encoding: 'utf8'});
      return [result.status, JSON.parse(result.stdout)];
    };
    const [status, good] = runCli(report);
    assert.equal(status, 0, JSON.stringify(good.issues));
    assert.deepEqual(Object.values(good.computedVerdicts), Array(6).fill('PASS'));

    for (const [file, revise, remap, code] of [
      ...[
        ['raw/offline.json', (r, hash) => { r.offlineEvidence.rawRefs[0] = hash; }],
        ['raw/parallel.json', (r, hash) => { r.overlapEvidence.rawRefs[0] = hash; }],
        ['raw/fused.json', (r, hash) => { r.overlapEvidence.fusedBlockRef = hash; }],
        ['raw/capacity.json', (r, hash) => { r.capacityEvidence.rawRefs[0] = hash; }],
        ['raw/ctl-disabled-zero.json', (r, hash) => { r.controls.disabledEngine.zeroedRefId = hash; }],
        ['raw/check-logits.json', (r, hash) => { r.correctness.checks.logits.refId = hash; }],
      ].flatMap(([file, remap]) => [
        [file, raw => { raw.hostClass = 'reference-laptop'; }, remap, 'evidence-record-invalid'],
        [file, raw => { delete raw.hostClass; }, remap, 'evidence-record-invalid'],
        [file, raw => { raw.hostId = 'another-machine-of-the-same-class'; }, remap, 'evidence-record-invalid'],
        [file, raw => { raw.splitConfigurationSha256 = sha('a'); }, remap, 'evidence-record-invalid'],
        [file, raw => { raw.controlConfigurationSha256 = sha('a'); }, remap, 'evidence-record-invalid'],
      ]),
      ['raw/offline.json', raw => raw.postDisconnectRequests.push({
        url: 'https://example.invalid/weights', required: true, source: 'external',
      }), (r, hash) => { r.offlineEvidence.rawRefs[0] = hash; }, 'evidence-record-invalid'],
      ['raw/parallel.json', raw => { raw.projections[1].startMs = raw.projections[0].endMs; },
        (r, hash) => { r.overlapEvidence.rawRefs[0] = hash; }, 'evidence-record-invalid'],
      ['raw/capacity.json', raw => {
        raw.bestSingle.precision.compute = 'FP32';
        setCapacityConfiguration(raw.bestSingle, raw.bestSingle.configuration.engines);
      },
        (r, hash) => { r.capacityEvidence.rawRefs[0] = hash; }, 'evidence-record-invalid'],
      ['raw/capacity.json', raw => {
        for (const arm of [raw.split, raw.bestSingle]) {
          arm.contextTokens = 1024;
          arm.modelBytes = report.model.fileBytes;
          setCapacityConfiguration(arm, arm.configuration.engines);
        }
      }, (r, hash) => {
        r.capacityEvidence.contextTokens = 1024;
        r.capacityEvidence.rawRefs[0] = hash;
      }, 'evidence-record-invalid'],
      ['raw/capacity.json', raw => { setCapacityConfiguration(raw.split, ['npu']); },
        (r, hash) => { r.capacityEvidence.rawRefs[0] = hash; }, 'evidence-record-invalid'],
      ['raw/capacity.json', raw => {
        raw.bestSingle.configuration.limits.allocationBytes = 64;
        rehashCapacityConfiguration(raw.bestSingle);
      }, (r, hash) => { r.capacityEvidence.rawRefs[0] = hash; }, 'evidence-record-invalid'],
      ['raw/check-logits.json', raw => { raw.completedAt = '2026-12-13T02:00:00.001Z'; },
        (r, hash) => { r.correctness.checks.logits.refId = hash; }, 'invalid-run'],
      ['raw/check-logits.json', raw => { raw.maxRatio = 1.01; },
        (r, hash) => { r.correctness.checks.logits.refId = hash; }, 'evidence-record-invalid'],
      ['raw/ctl-disabled-zero.json', raw => { raw.substantiveCount = 1; },
        (r, hash) => { r.controls.disabledEngine.zeroedRefId = hash; }, 'evidence-record-invalid'],
    ]) {
      const full = join(dir, file);
      const original = readFileSync(full, 'utf8');
      const raw = JSON.parse(original);
      revise(raw);
      const content = `${JSON.stringify(raw)}\n`;
      const candidate = structuredClone(report);
      const entry = candidate.provenance.rawRefs.find(ref => ref.path === file);
      entry.sha256 = createHash('sha256').update(content).digest('hex');
      entry.bytes = Buffer.byteLength(content);
      remap(candidate, entry.sha256);
      writeFileSync(full, content);
      const [exit, rejected] = runCli(candidate);
      assert.equal(exit, 2, file);
      assert.ok(rejected.issues.some(i => i.code === code), JSON.stringify(rejected.issues));
      assert.equal(Object.values(rejected.computedVerdicts).filter(v => v === 'PASS').length, 0, file);
      writeFileSync(full, original);
    }

    const edited = structuredClone(report);
    edited.correctness.toleranceFreeze.tolerances.fp16.logits.atol = 99999;
    const [freezeExit, freezeRejected] = runCli(edited);
    assert.equal(freezeExit, 2);
    assert.ok(freezeRejected.issues.some(i => i.code === 'tolerance-ungrounded'));

    const entry = report.provenance.rawRefs.find(ref => ref.path === 'raw/run-1.ndjson');
    const full = join(dir, entry.path);
    const original = readFileSync(full, 'utf8');
    const raw = original.trimEnd().split('\n').map(JSON.parse).find(r => r.partition === 'confirmation');
    const content = original + JSON.stringify({...raw, sourceRecordId: 'unreported-confirmation'}) + '\n';
    writeFileSync(full, content);
    entry.sha256 = createHash('sha256').update(content).digest('hex');
    entry.bytes = Buffer.byteLength(content);
    for (const run of report.runs) run.rawRef = entry.sha256;
    const [exit, rejected] = runCli(report);
    assert.equal(exit, 2);
    assert.deepEqual(rejected.issues, [{code: 'preregistration-invalid', field: 'runs.unreportedConfirmation'}]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('verified preregistration bytes bind pair count, freeze timestamp and seed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-prereg-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const reportPath = join(dir, 'report.json');
    const report = realify(targetReport(winRuns()), dir);
    function validate() {
      writeFileSync(reportPath, JSON.stringify(report));
      const result = spawnSync(process.execPath, [cli, reportPath], {encoding: 'utf8'});
      return [result.status, JSON.parse(result.stdout)];
    }
    const [status, valid] = validate();
    assert.equal(status, 0, JSON.stringify(valid.issues));
    assert.equal(valid.computedVerdicts.benefit, 'PASS');
    const prereg = report.design.confirmation.preregistration;
    for (const [field, value] of Object.entries({
      plannedPairsPerSession: 5, frozenAt: '2026-12-13T01:45:00.000Z',
    })) {
      const original = prereg[field];
      prereg[field] = value;
      const [exit, result] = validate();
      assert.equal(exit, 2, field);
      assert.ok(result.issues.some(i => i.code === 'preregistration-invalid'
        && i.field === `design.confirmation.preregistration.${field}`));
      assert.notEqual(result.computedVerdicts.benefit, 'PASS');
      prereg[field] = original;
    }

    report.design.seed = 1;
    const [editedSeedStatus, editedSeed] = validate();
    assert.equal(editedSeedStatus, 2);
    assert.ok(editedSeed.issues.some(i => i.code === 'preregistration-invalid'
      && i.field === 'design.seed'));

    const fivePairRuns = winRuns().filter(run => run.partition !== 'confirmation');
    for (const workload of WORKLOADS) {
      for (const [sessionId, startMinute] of [['sess-a', 120], ['sess-b', 180]]) {
        fivePairRuns.push(...makeRuns({sessionId, startMinute, pairs: 5,
          ratio: 0.8, workloadId: workload.id}));
      }
    }
    const underfilled = realify(targetReport(fivePairRuns), dir);
    underfilled.design.confirmation.preregistration.plannedPairsPerSession = 5;
    writeFileSync(reportPath, JSON.stringify(underfilled));
    const result = spawnSync(process.execPath, [cli, reportPath], {encoding: 'utf8'});
    assert.equal(result.status, 2);
    const rejected = JSON.parse(result.stdout);
    assert.ok(rejected.issues.some(i => i.code === 'confirmation-underfilled'));
    assert.equal(rejected.computedVerdicts.benefit, 'INCONCLUSIVE');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('F1: verified raw bytes bind source IDs and timing values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-binding-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const reportPath = join(dir, 'report.json');
    const report = realify(targetReport(winRuns()), dir);
    function validate(candidate) {
      writeFileSync(reportPath, JSON.stringify(candidate));
      const result = spawnSync(process.execPath, [cli, reportPath], {encoding: 'utf8'});
      return [result.status, JSON.parse(result.stdout)];
    }
    const [status, valid] = validate(report);
    assert.equal(status, 0, JSON.stringify(valid.issues));
    assert.equal(valid.computedVerdicts.benefit, 'PASS');
    const index = report.runs.findIndex(r => r.partition === 'confirmation' && r.arm === 'split');
    for (const [field, value] of Object.entries({
      sourceRecordId: 'invented-record', e2eMs: 400, p95ItlMs: 25, ttftMs: 20,
      promptTokPerS: 900, decodeTokPerS: 100, synchronized: false,
    })) {
      const forged = structuredClone(report);
      forged.runs[index][field] = value;
      const [exit, result] = validate(forged);
      assert.equal(exit, 2, field);
      assert.ok(result.issues.some(i => i.code === 'evidence-ref-missing'
        && i.field.startsWith(`runs[${index}].`)), field);
      assert.notEqual(result.computedVerdicts.benefit, 'PASS', field);
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('F2: seeded chronology uses the first arm, not the split arm', () => {
  const report = targetReport(winRuns());
  const rows = report.runs.filter(r => r.partition === 'confirmation'
    && r.sessionId === 'sess-a' && r.workloadId === 'w32x64');
  const i = rows.findIndex((r, idx) => idx % 2 === 0 && r.orderPattern === 'AB'
    && rows[idx + 2]?.orderPattern === 'BA');
  assert.ok(i >= 0, 'fixture needs adjacent AB then BA');
  const abSplit = rows[i + 1];
  const baControl = rows[i + 2];
  const first = Date.parse(abSplit.startedAt);
  baControl.startedAt = new Date(first - 1000).toISOString();
  assert.equal(validateMeasureReport(targetReport(winRuns())).computedVerdicts.benefit, 'PASS');
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some(i => i.code === 'order-unbalanced' && i.field === 'runs.orderPattern'),
    JSON.stringify(result.issues));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
});

test('F3: a pilot pair must match workload, prompt and session', () => {
  assert.equal(validateMeasureReport(targetReport(winRuns())).computedVerdicts.benefit, 'PASS');
  for (const [field, value] of Object.entries({
    workloadId: 'w512x64', promptId: 'other-pilot-prompt', sessionId: 'other-session',
  })) {
    const report = targetReport(winRuns());
    const control = report.runs.find(r => r.partition === 'pilot'
      && r.workloadId === 'w32x64' && r.arm === 'control');
    control[field] = value;
    const result = validateMeasureReport(report);
    assert.ok(result.issues.some(i => i.code === 'pilot-pairs-insufficient'
      && i.field === 'runs.pilot.w32x64'), field);
    assert.notEqual(result.computedVerdicts.benefit, 'PASS', field);
  }
});

test('NaN run timings cannot compute a benefit pass', () => {
  const runs = winRuns();
  runs.find((run) => run.partition === 'confirmation').e2eMs = NaN;
  const result = validateMeasureReport(targetReport(runs));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
  assert.ok(result.issues.some((i) => i.code === 'invalid-run'));
});

test('additional F1: verified timing or unrelated outcome files cannot certify outcomes', () => {
  const timing = sha('a');
  const valid = targetReport(winRuns());
  addOptionalEvidence(valid);
  assert.deepEqual(Object.values(validateMeasureReport(valid).computedVerdicts), Array(6).fill('PASS'));
  for (const [label, mutate] of [
    ['disabled', r => { r.controls.disabledEngine.zeroedRefId = r.controls.disabledEngine.positiveRefId; }],
    ['fallback', r => { r.controls.forcedFallback.refId = timing; }],
    ['corruption', r => { r.controls.corruptedInput.refId = timing; }],
    ['canary', r => { r.controls.canaries.headInputCorruption.refId = timing; }],
    ['check', r => { r.correctness.checks.logits.refId = timing; }],
    ['reference', r => { r.correctness.reference.refId = timing; }],
    ['offline', r => { r.offlineEvidence.rawRefs = [timing]; }],
    ['overlap', r => { r.overlapEvidence.fusedBlockRef = timing; }],
    ['capacity', r => { r.capacityEvidence.achievedSpeedTokensPerSec *= 2; }],
  ]) {
    const report = structuredClone(valid);
    mutate(report);
    const result = validateMeasureReport(report);
    assert.equal(result.ok, false, label);
    assert.equal(Object.values(result.computedVerdicts).filter(v => v === 'PASS').length, 0, label);
  }
});

test('F15: capacity requires bound split execution and the selected single-engine configuration', () => {
  const report = targetReport(winRuns());
  addOptionalEvidence(report);
  assert.equal(validateMeasureReport(report).computedVerdicts.capacity, 'PASS');
  for (const [label, edit] of [
    ['two single-engine variants', raw => setCapacityConfiguration(raw.split, ['npu'])],
    ['multi-engine control', raw => setCapacityConfiguration(raw.bestSingle, ['igpu', 'npu'])],
    ['different single engine', raw => setCapacityConfiguration(raw.bestSingle, ['cpu'])],
    ['duplicate engine', raw => setCapacityConfiguration(raw.split, ['npu', 'npu'])],
    ['mismatched digest', raw => { raw.split.configurationSha256 = sha('1'); }],
    ['no collector configuration', raw => { delete raw.split.configuration; }],
    ['no observed split', raw => { delete raw.split.observedSubstantiveEngines; }],
    ['unobserved second engine', raw => { raw.split.observedSubstantiveEngines = ['npu']; }],
  ]) {
    const result = validateMeasureReport(report, FROZEN_PLAN, fixtureOps(), artifacts => edit(artifacts.get(CAPACITY_REF)));
    assert.equal(result.computedVerdicts.capacity, 'UNKNOWN', label);
    assert.ok(result.issues.some(i => i.code === 'evidence-record-invalid' && i.field === 'capacityEvidence'), label);
  }
});

test('F18: rehashed capacity settings must match the actual frozen arms', () => {
  const report = targetReport(winRuns());
  addOptionalEvidence(report);
  assert.equal(validateMeasureReport(report).computedVerdicts.capacity, 'PASS');
  for (const [name, edit] of [
    ['bestSingle', c => { c.limits.allocationBytes = 64; }],
    ['bestSingle', c => { delete c.limits; }],
    ['bestSingle', c => { c.extraAllocationCap = 64; }],
    ['bestSingle', c => { c.modelSettings.threads = 1; }],
    ['split', c => { c.limits.allocationBytes = 64; }],
    ['split', c => { c.runtime = 'other-runtime'; }],
    ['split', c => { c.engines = ['cpu', 'npu']; }],
    ['split', c => { c.placement.cuts[0].afterLayer += 1; }],
    ['split', c => { delete c.modelSettings; }],
  ]) {
    const result = validateMeasureReport(report, FROZEN_PLAN, fixtureOps(), artifacts => {
      const arm = artifacts.get(CAPACITY_REF)[name];
      edit(arm.configuration);
      if (name === 'split') arm.observedSubstantiveEngines = [...arm.configuration.engines];
      rehashCapacityConfiguration(arm);
    });
    assert.equal(result.computedVerdicts.capacity, 'UNKNOWN', `${name}: ${edit}`);
    assert.ok(result.issues.some(i => i.code === 'evidence-record-invalid' && i.field === 'capacityEvidence'));
  }
});

test('F18: matching capacity arms cannot change the frozen precision together', () => {
  const report = targetReport(winRuns());
  addOptionalEvidence(report);
  assert.equal(validateMeasureReport(report).computedVerdicts.capacity, 'PASS');
  const result = validateMeasureReport(report, FROZEN_PLAN, fixtureOps(), artifacts => {
    const {split, bestSingle} = artifacts.get(CAPACITY_REF);
    for (const arm of [split, bestSingle]) {
      arm.precision = {...arm.precision, kv: 'INT4'};
      rehashCapacityConfiguration(arm);
    }
  });
  assert.equal(result.computedVerdicts.capacity, 'UNKNOWN');
  assert.ok(result.issues.some(i => i.code === 'evidence-record-invalid' && i.field === 'capacityEvidence'));
});

test('F15: capacity cannot inflate byte size for the same model hash', () => {
  const report = targetReport(winRuns());
  addOptionalEvidence(report);
  const validate = (modelBytes, contextTokens) => {
    report.capacityEvidence.contextTokens = contextTokens;
    return validateMeasureReport(report, FROZEN_PLAN, fixtureOps(), artifacts => {
      const {split, bestSingle} = artifacts.get(CAPACITY_REF);
      for (const arm of [split, bestSingle]) {
        arm.modelSha256 = report.model.fileSha256;
        arm.modelBytes = modelBytes;
        arm.contextTokens = contextTokens;
        setCapacityConfiguration(arm, arm.configuration.engines);
      }
    });
  };
  assert.equal(validate(report.model.fileBytes, 4096).computedVerdicts.capacity, 'PASS');
  const inflated = validate(report.model.fileBytes + 1, report.model.contextTokens);
  assert.equal(inflated.computedVerdicts.capacity, 'UNKNOWN');
  assert.ok(inflated.issues.some(i => i.code === 'evidence-record-invalid'));
});

test('F16: confirmation starts strictly after every collector correctness result', () => {
  const report = targetReport(winRuns());
  const validate = completedAt => validateMeasureReport(report, FROZEN_PLAN, fixtureOps(), artifacts => {
    artifacts.get(CHECK_REFS.fullBlock).completedAt = completedAt;
  });
  assert.equal(validate('2026-12-13T01:59:59.999Z').computedVerdicts.benefit, 'PASS');
  for (const [completedAt, code] of [
    ['2026-12-13T02:00:00.001Z', 'invalid-run'],
    ['2026-12-13T02:00:00.000Z', 'invalid-run'],
    ['2026-12-12T23:59:59.999Z', 'evidence-record-invalid'],
    [undefined, 'evidence-record-invalid'],
    ['not a timestamp', 'evidence-record-invalid'],
    ['2026-12-13T00:00:01.000', 'evidence-record-invalid'],
  ]) {
    const result = validate(completedAt);
    assert.equal(result.computedVerdicts.benefit, 'INCONCLUSIVE', String(completedAt));
    assert.ok(result.issues.some(i => i.code === code), String(completedAt));
  }
});

test('F16: confirmation chronology cannot rely on the validator local time zone', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  const first = report.runs.find(run => run.partition === 'confirmation');
  first.startedAt = first.startedAt.slice(0, -1);
  const result = validateMeasureReport(report);
  assert.equal(result.computedVerdicts.benefit, 'INCONCLUSIVE');
  assert.ok(result.issues.some(i => i.code === 'invalid-run' && i.field.endsWith('.startedAt')));
});

function addOptionalEvidence(report) {
  report.overlapEvidence = {parallelProjectionsExecuted: true, joinsMeasured: true,
    commonCompletion: true, fusedBlockRef: FUSED_REF, rawRefs: [OVERLAP_REF]};
  report.capacityEvidence = {modelId: 'k2-horizon-7b', contextTokens: 4096,
    completedOnSplit: true, bestSingleCompleted: false, matchedPrecisionModelContext: true,
    workloadRef: 'w3968x128', achievedSpeedTokensPerSec: 42, rawRefs: [CAPACITY_REF]};
  report.offlineEvidence = {provisioned: true, browserClosed: true, disconnected: true,
    relaunchedViaEntry: true, promptAnswered: true, followUpSameConversation: true,
    stopped: true, freshConversation: true, networkDisabled: true, localModelUsed: true,
    rawRefs: [OFFLINE_REF]};
}

test('additional F2: report edits cannot change the verified tolerance freeze', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  for (const mutate of [
    f => { f.tolerances.fp16.logits.atol = 99999; },
    f => { f.inputPromptIds = ['different-input']; },
    f => { f.frozenAt = '2026-12-11T00:00:00.000Z'; },
    f => { f.refGrounding.referenceRunSha256s[0] = sha('a'); },
  ]) {
    const edited = structuredClone(report);
    mutate(edited.correctness.toleranceFreeze);
    assert.ok(codes(edited).includes('tolerance-ungrounded'));
  }
});

test('additional F3: confirmation cannot substitute a scheduled sample or selected cut', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  const {pairId, workloadId, promptId} = report.runs.find(r => r.partition === 'confirmation');
  for (const field of ['pairId', 'sourceRecordId', 'promptId']) {
    const replacement = structuredClone(report);
    replacement.workloads.find(w => w.id === workloadId).promptIds.push(`${promptId}-replacement`);
    for (const run of replacement.runs.filter(r => r.pairId === pairId)) run[field] += '-replacement';
    assert.ok(validateMeasureReport(replacement).issues.some(i =>
      i.code === 'preregistration-invalid' && i.field.endsWith('.schedule')), field);
  }
  for (const mutate of [
    r => { r.placement.cuts[0].afterLayer += 1; },
    r => { r.design.confirmation.arms.control.engine = 'cpu'; },
    r => { r.runs.find(row => row.partition === 'confirmation').configurationSha256 = sha('1'); },
    r => { r.runs.find(row => row.partition === 'confirmation').preregistrationSha256 = sha('1'); },
  ]) {
    const changed = structuredClone(report);
    mutate(changed);
    assert.ok(codes(changed).includes('preregistration-invalid'));
  }
});

test('additional F5: analyzer-rejected collector runs block every PASS', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.igpuNpu, 'PASS');
  for (const [field, value] of [['e2eMs', -1], ['p95ItlMs', -1], ['runId', 12], ['arm', 'other'],
    ['instability', undefined], ['memoryPressure', undefined]]) {
    const broken = structuredClone(report);
    broken.runs.find(r => r.partition === 'confirmation' && r.arm === 'split')[field] = value;
    const result = validateMeasureReport(broken);
    assert.ok(result.issues.some(i => i.code === 'invalid-run'), field);
    assert.equal(Object.values(result.computedVerdicts).filter(v => v === 'PASS').length, 0, field);
  }
});

test('additional F5: an analyzer-only rejection invalidates the report', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.igpuNpu, 'PASS');
  report.runs.find(r => r.partition === 'pilot').p95ItlMs = -1;
  const rejected = validateMeasureReport(report);
  assert.equal(rejected.ok, false);
  assert.deepEqual(rejected.issues, [{code: 'invalid-run', field: 'runs'}]);
  assert.equal(Object.values(rejected.computedVerdicts).filter(v => v === 'PASS').length, 0);
});

let winCache = null;
const winRuns = () => {
  if (!winCache) {
    winCache = WORKLOADS.flatMap((workload) => [
      ...makeRuns({sessionId: 'sess-pilot', pairs: 2, ratio: 1, workloadId: workload.id,
        partition: 'warmup', startMinute: 30}),
      ...makeRuns({sessionId: 'sess-pilot', pairs: 5, ratio: 0.9, workloadId: workload.id,
        partition: 'pilot', startMinute: 60}),
      ...makeRuns({sessionId: 'sess-a', pairs: 12, ratio: 0.8, workloadId: workload.id, startMinute: 120}),
      ...makeRuns({sessionId: 'sess-b', pairs: 12, ratio: 0.8, workloadId: workload.id, startMinute: 180}),
    ]);
  }
  return structuredClone(winCache);
};

FROZEN_PLAN.comparison = comparisonSettings();
FROZEN_PLAN.schedule = fixtureSchedule(winRuns());

function fixtureSchedule(runs) {
  return runs.filter(r => r.partition === 'confirmation' && r.arm === 'split')
    .map(({sessionId, workloadId, pairId, promptId, sourceRecordId}) => ({
      sessionId, workloadId, pairId, promptId, splitSourceRecordId: sourceRecordId,
      controlSourceRecordId: `${pairId}-control-src`,
    }));
}

test('benefit cannot PASS when prerequisites or attribution are invalid', () => {
  const noCanary = targetReport(winRuns());
  delete noCanary.controls.canaries.kvSuffixCorruption;
  const canaryResult = validateMeasureReport(noCanary);
  assert.notEqual(canaryResult.computedVerdicts.benefit, 'PASS');
  assert.notEqual(canaryResult.computedVerdicts.heterogeneous, 'PASS');

  const telemetryOnlyEngine = targetReport(winRuns());
  telemetryOnlyEngine.ops[3].evidence.kind = 'graph-device-telemetry';
  const engineResult = validateMeasureReport(telemetryOnlyEngine, FROZEN_PLAN, telemetryOnlyEngine.ops);
  assert.ok(engineResult.issues.some((i) => i.code === 'attribution-evidence-incomplete'));
  assert.notEqual(engineResult.computedVerdicts.benefit, 'PASS');
  assert.notEqual(engineResult.computedVerdicts.heterogeneous, 'PASS');
});

test('io and transfer kinds are not substantive model math', () => {
  const report = targetReport(winRuns());
  report.ops[1].kind = 'transfer';
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some((i) => i.code === 'substantive-misclaim'));
  assert.notEqual(result.computedVerdicts.heterogeneous, 'PASS');
});

test('offline PASS needs the complete approved sequence', () => {
  const report = targetReport(winRuns());
  report.offlineEvidence = {provisioned: true, browserClosed: true, disconnected: true,
    relaunchedViaEntry: true, promptAnswered: true, followUpSameConversation: true,
    stopped: true, freshConversation: true, networkDisabled: true, localModelUsed: true,
    rawRefs: [OFFLINE_REF]};
  assert.equal(validateMeasureReport(report).computedVerdicts.offline, 'PASS');
  const broken = structuredClone(report);
  broken.offlineEvidence.followUpSameConversation = false;
  assert.notEqual(validateMeasureReport(broken).computedVerdicts.offline, 'PASS');
});

test('preregistration frozen after confirmation runs began is invalid', () => {
  const report = targetReport(winRuns());
  report.design.confirmation.preregistration.frozenAt = '2026-12-14T00:00:00.000Z';
  const result = validateMeasureReport(report, { ...FROZEN_PLAN,
    frozenAt: report.design.confirmation.preregistration.frozenAt });
  assert.ok(result.issues.some(i => i.code === 'preregistration-after-confirmation'));
});

test('two sessions on different workloads confirm neither workload', () => {
  const runsB = makeRuns({sessionId: 'sess-b', pairs: 12, ratio: 0.8, startMinute: 180});
  runsB.forEach((run) => { run.workloadId = 'w512x64'; });
  const runs = [...makeRuns({sessionId: 'sess-a', pairs: 12, ratio: 0.8, startMinute: 120}), ...runsB];
  const result = validateMeasureReport(targetReport(runs));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
  assert.ok(result.issues.some((i) => i.code === 'confirmation-underfilled'));
});

test('zero control p95 baseline is an invalid run, never a pass', () => {
  const runs = winRuns();
  runs.find((run) => run.partition === 'confirmation' && run.arm === 'control').p95ItlMs = 0;
  const result = validateMeasureReport(targetReport(runs));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
  assert.ok(result.issues.some((i) => i.code === 'invalid-run'));
});

test('a wholly missing workload blocks every PASS', () => {
  const runs = winRuns().filter((run) => run.workloadId !== 'w3968x128');
  const result = validateMeasureReport(targetReport(runs));
  assert.ok(result.issues.some((i) => i.code === 'confirmation-underfilled'));
  for (const verdict of Object.values(result.computedVerdicts)) assert.notEqual(verdict, 'PASS');
});

test('any single issue blocks every PASS verdict', () => {
  const report = targetReport(winRuns());
  report.browser.version = '';
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some((i) => i.code === 'browser-info-missing'));
  for (const verdict of Object.values(result.computedVerdicts)) assert.notEqual(verdict, 'PASS');
});

test('every correctness check and the reference need a verified ref', () => {
  for (const name of ['cutIntermediate', 'kvSuffix', 'logits', 'fullBlock']) {
    const report = targetReport(winRuns());
    delete report.correctness.checks[name].refId;
    const result = validateMeasureReport(report);
    assert.ok(result.issues.some((i) => i.code === 'evidence-ref-missing'), name);
    assert.notEqual(result.computedVerdicts.heterogeneous, 'PASS', name);
  }
  const greedy = targetReport(winRuns());
  delete greedy.correctness.checks.greedyNextToken.refId;
  const greedyResult = validateMeasureReport(greedy);
  assert.ok(greedyResult.issues.some((i) => i.code === 'evidence-ref-missing'));
  assert.notEqual(greedyResult.computedVerdicts.heterogeneous, 'PASS');
  const reference = targetReport(winRuns());
  delete reference.correctness.reference.refId;
  const referenceResult = validateMeasureReport(reference);
  assert.ok(referenceResult.issues.some((i) => i.code === 'evidence-ref-missing'));
  assert.notEqual(referenceResult.computedVerdicts.heterogeneous, 'PASS');
});

test('arm chronology must agree with orderPattern and startedAt must be present', () => {
  const swapped = targetReport(winRuns());
  const pairId = swapped.runs.find((run) => run.partition === 'confirmation' && run.orderPattern === 'AB').pairId;
  const arms = swapped.runs.filter((run) => run.pairId === pairId);
  const firstStamp = arms[0].startedAt;
  arms[0].startedAt = arms[1].startedAt;
  arms[1].startedAt = firstStamp;
  const swappedResult = validateMeasureReport(swapped);
  assert.ok(swappedResult.issues.some((i) => i.code === 'invalid-run'));
  assert.notEqual(swappedResult.computedVerdicts.benefit, 'PASS');

  const missing = targetReport(winRuns());
  delete missing.runs.find((run) => run.partition === 'confirmation').startedAt;
  const missingResult = validateMeasureReport(missing);
  assert.ok(missingResult.issues.some((i) => i.code === 'invalid-run'));
  assert.notEqual(missingResult.computedVerdicts.benefit, 'PASS');
});

test('preregistered pairs below the floor of five are invalid', () => {
  const report = targetReport(winRuns());
  report.design.confirmation.preregistration.plannedPairsPerSession = 3;
  const result = validateMeasureReport(report, {...FROZEN_PLAN, plannedPairsPerSession: 3});
  assert.ok(result.issues.some((i) => i.code === 'preregistration-invalid'));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
  const floorRuns = winRuns().filter(r => r.partition !== 'confirmation');
  for (const {id} of WORKLOADS) {
    for (const [sessionId, startMinute] of [['sess-a', 120], ['sess-b', 180]]) {
      floorRuns.push(...makeRuns({sessionId, startMinute, workloadId: id, pairs: 5, ratio: 0.8}));
    }
  }
  const floored = targetReport(floorRuns);
  floored.design.confirmation.preregistration.plannedPairsPerSession = 5;
  const resultAtFloor = validateMeasureReport(floored, {...FROZEN_PLAN, plannedPairsPerSession: 5,
    schedule: fixtureSchedule(floorRuns)});
  assert.equal(resultAtFloor.ok, true, JSON.stringify(resultAtFloor.issues));
  assert.equal(resultAtFloor.computedVerdicts.benefit, 'PASS');
});

test('fresh-ID exact duplicate samples are duplicate-run; distinct measurements are not', () => {
  const base = winRuns();
  const pairId = base.find((run) => run.partition === 'confirmation').pairId;
  const copies = base.filter((run) => run.pairId === pairId).map((run) => ({
    ...run, runId: `${run.runId}-copy`, sourceRecordId: `${run.sourceRecordId}-copy`,
    pairId: `${pairId}-copy`}));
  const dup = validateMeasureReport(targetReport([...base, ...copies]));
  assert.ok(dup.issues.some((i) => i.code === 'duplicate-run'));
  assert.notEqual(dup.computedVerdicts.benefit, 'PASS');
  const distinct = copies.map((run) => ({...run,
    startedAt: new Date(Date.parse(run.startedAt) + 3600000).toISOString(),
    e2eMs: run.e2eMs * 1.01}));
  const distinctResult = validateMeasureReport(targetReport([...base, ...distinct]));
  assert.equal(distinctResult.issues.some((i) => i.code === 'duplicate-run'), false);
});

test('confirmation needs counted pilot and warmup records, not declared counts', () => {
  const noPilot = validateMeasureReport(targetReport(
    winRuns().filter((run) => run.partition !== 'pilot')));
  assert.ok(noPilot.issues.some((i) => i.code === 'pilot-pairs-insufficient'));
  assert.notEqual(noPilot.computedVerdicts.benefit, 'PASS');
  const noWarmup = validateMeasureReport(targetReport(
    winRuns().filter((run) => run.partition !== 'warmup')));
  assert.ok(noWarmup.issues.some((i) => i.code === 'pilot-warmups-insufficient'));
  assert.notEqual(noWarmup.computedVerdicts.benefit, 'PASS');
});

test('pilot screen excludes late warmups and pairs with even one late arm', () => {
  assert.equal(validateMeasureReport(targetReport(winRuns())).computedVerdicts.benefit, 'PASS');
  for (const [partition, code] of [
    ['warmup', 'pilot-warmups-insufficient'], ['pilot', 'pilot-pairs-insufficient'],
  ]) {
    for (const when of ['freeze', 'after confirmation', 'invalid']) {
      const report = targetReport(winRuns());
      for (const run of report.runs) {
        if (run.partition !== partition || (partition === 'pilot' && run.arm !== 'split')) continue;
        run.startedAt = when === 'freeze' ? report.design.confirmation.preregistration.frozenAt
          : when === 'invalid' ? 'invalid' : new Date(Date.parse(run.startedAt) + 14400000).toISOString();
      }
      const result = validateMeasureReport(report);
      assert.ok(result.issues.some(i => i.code === code), `${partition}: ${when}`);
      assert.notEqual(result.computedVerdicts.benefit, 'PASS');
    }
  }
});

test('F11: pilot and warmup completion must strictly precede the freeze', () => {
  for (const [partition, code] of [
    ['warmup', 'pilot-warmups-insufficient'], ['pilot', 'pilot-pairs-insufficient'],
  ]) {
    const report = targetReport(winRuns());
    assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
    const rows = report.runs.filter(run => run.partition === partition
      && run.workloadId === 'w32x64' && (partition === 'warmup' || run.arm === 'split'));
    for (const shift of [0, 0.5, 7_200_000]) {
      for (const run of rows) {
        run.e2eMs = Date.parse(FROZEN_PLAN.frozenAt) - Date.parse(run.startedAt) + shift;
      }
      const result = validateMeasureReport(report);
      assert.ok(result.issues.some(i => i.code === code), `${partition}, offset ${shift}`);
      assert.notEqual(result.computedVerdicts.benefit, 'PASS');
    }
  }
});

test('F11: unsynchronized warmups and overlapping pilot arms do not count', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  for (const row of report.runs.filter(r => r.workloadId === 'w32x64')) {
    if (row.partition === 'warmup') row.synchronized = false;
    if (row.partition === 'pilot') row.e2eMs = 30_001;
  }
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some(i => i.code === 'pilot-warmups-insufficient'));
  assert.ok(result.issues.some(i => i.code === 'pilot-pairs-insufficient'));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
});

test('F11: surplus warmups cannot overlap confirmation', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  report.runs.find(run => run.partition === 'warmup').e2eMs = 7_200_000;
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some(i => i.code === 'invalid-run' && i.field === 'runs.startedAt'));
  assert.notEqual(result.computedVerdicts.benefit, 'PASS');
});

test('F12: collector workload dimensions must exist, match the canonical workload and bind to the row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-workload-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const path = join(dir, 'report.json');
    const runCli = report => {
      writeFileSync(path, JSON.stringify(report));
      const result = spawnSync(process.execPath, [cli, path], {encoding: 'utf8'});
      return [result.status, JSON.parse(result.stdout)];
    };
    const [exit, good] = runCli(realify(targetReport(winRuns()), dir));
    assert.equal(exit, 0, JSON.stringify(good.issues));
    assert.equal(good.computedVerdicts.benefit, 'PASS');
    for (const [partition, key, value, editRow, code] of [
      ['confirmation', 'genSteps', 32, false, 'evidence-ref-missing'],
      ['confirmation', 'genSteps', 32, true, 'workload-size-mismatch'],
      ['confirmation', 'capacityTokens', 512, true, 'workload-size-mismatch'],
      ['confirmation', 'promptTokens', 16, true, 'workload-size-mismatch'],
      ['confirmation', 'promptTokens', undefined, true, 'workload-size-mismatch'],
      ['pilot', 'genSteps', undefined, true, 'workload-size-mismatch'],
      ['warmup', 'capacityTokens', undefined, true, 'workload-size-mismatch'],
    ]) {
      const candidate = targetReport(winRuns());
      const rowIndex = candidate.runs.findIndex(r => r.partition === partition && r.arm === 'split');
      const row = candidate.runs[rowIndex];
      const original = row[key];
      row[key] = value;
      realify(candidate, dir);
      if (!editRow) row[key] = original;
      const [status, rejected] = runCli(candidate);
      assert.equal(status, 2, `${partition} ${key} ${value}`);
      assert.ok(rejected.issues.some(i => i.code === code && i.field === `runs[${rowIndex}].${key}`),
        JSON.stringify(rejected.issues));
      assert.notEqual(rejected.computedVerdicts.benefit, 'PASS');
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('every run needs a resolvable rawRef and a unique sourceRecordId', () => {
  const badRef = targetReport(winRuns());
  badRef.runs[0].rawRef = 'deadbeef'.repeat(8);
  const refResult = validateMeasureReport(badRef);
  assert.ok(refResult.issues.some((i) => i.code === 'evidence-ref-missing'));
  assert.notEqual(refResult.computedVerdicts.benefit, 'PASS');
  const dupSource = targetReport(winRuns());
  dupSource.runs[1].sourceRecordId = dupSource.runs[0].sourceRecordId;
  assert.ok(validateMeasureReport(dupSource).issues
    .some((i) => i.code === 'duplicate-run'));
  const missingSource = targetReport(winRuns());
  delete missingSource.runs[0].sourceRecordId;
  assert.ok(validateMeasureReport(missingSource).issues
    .some((i) => i.code === 'evidence-ref-missing'));
});

test('R3 attribution: verified timing bytes cannot stand in for device signals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-attribution-'));
  try {
    const cli = new URL('../tools/measure/validate-report.mjs', import.meta.url).pathname;
    const path = join(dir, 'report.json');
    const report = realify(targetReport(winRuns()), dir);
    const validate = () => {
      writeFileSync(path, JSON.stringify(report));
      const result = spawnSync(process.execPath, [cli, path], {encoding: 'utf8'});
      return [result.status, JSON.parse(result.stdout)];
    };
    const [status, valid] = validate();
    assert.equal(status, 0, JSON.stringify(valid.issues));
    assert.equal(valid.computedVerdicts.igpuNpu, 'PASS');
    const originalOps = structuredClone(report.ops);
    for (const mutate of [
      ops => { for (const op of ops) op.evidence.refId = report.runs[0].rawRef; },
      ops => { ops[0].evidence.kind = 'trace'; },
      ops => { ops[0].evidence.sourceRecordId = ops[3].evidence.sourceRecordId; },
      ops => { ops[0].observedEngine = 'igpu'; },
      ops => { ops[0].kind = 'linear'; },
      ops => { ops[0].layers = [1, 10]; },
      ops => { for (const op of ops) op.correlationRef = 'different-answer'; },
    ]) {
      report.ops = structuredClone(originalOps);
      mutate(report.ops);
      const [exit, rejected] = validate();
      assert.equal(exit, 2, JSON.stringify(rejected));
      assert.ok(rejected.issues.some(i => i.code === 'attribution-record-invalid'));
      assert.equal(rejected.computedVerdicts.igpuNpu, 'UNKNOWN');
    }
    report.ops = originalOps;
    const counter = report.ops[1];
    const trace = report.ops[3];
    const entry = report.provenance.rawRefs.find(ref => ref.sha256 === counter.evidence.refId);
    const signals = attributionRecords(sha('2'));
    for (const records of [
      [{...signals[0], counterDelta: 0}, signals[1]],
      [signals[0], {...signals[1], activeDurationNs: 0}],
      [...signals, signals[1]],
    ]) {
      const content = records.map(record => JSON.stringify(record) + '\n').join('');
      writeFileSync(join(dir, entry.path), content);
      entry.sha256 = createHash('sha256').update(content).digest('hex');
      entry.bytes = Buffer.byteLength(content);
      counter.evidence.refId = entry.sha256;
      trace.evidence.refId = entry.sha256;
      const [exit, rejected] = validate();
      assert.equal(exit, 2);
      assert.ok(rejected.issues.some(i => i.code === 'attribution-record-invalid'));
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('R3 seed: choosing the observed order seed after collection cannot certify it', () => {
  assert.equal(validateMeasureReport(targetReport(winRuns())).computedVerdicts.benefit, 'PASS');
  const report = targetReport(winRuns());
  const seed = 1;
  const order = expectedOrderSequence(seed, 12);
  for (const run of report.runs) {
    if (run.partition !== 'confirmation') continue;
    const expected = order[Number(run.pairId.split('-').at(-1))];
    if (expected === run.orderPattern) continue;
    const earlier = (run.orderPattern === 'AB') === (run.arm === 'split');
    run.startedAt = new Date(Date.parse(run.startedAt) + (earlier ? 30000 : -30000)).toISOString();
    run.orderPattern = expected;
  }
  report.design.seed = seed;
  const result = validateMeasureReport(report);
  assert.ok(result.issues.some(i => i.code === 'preregistration-invalid'
    && i.field === 'design.seed'), JSON.stringify(result));
  assert.ok(result.issues.some(i => i.code === 'order-unbalanced'));
});

test('R3 sessions: undeclared losing pairs cannot issue a benefit FAIL', () => {
  assert.equal(validateMeasureReport(targetReport(winRuns())).computedVerdicts.benefit, 'PASS');
  const report = targetReport([...winRuns(),
    ...makeRuns({sessionId: 'sess-extra', pairs: 5, ratio: 1.2, startMinute: 240})]);
  const result = validateMeasureReport(report);
  assert.equal(result.computedVerdicts.benefit, 'INCONCLUSIVE');
  assert.ok(result.issues.some(i => i.code === 'confirmation-session-undeclared'));
});

test('R3 sessions: a valid declared session can still establish benefit FAIL', () => {
  const report = targetReport(winRuns());
  for (const run of report.runs) {
    if (run.partition === 'confirmation' && run.sessionId === 'sess-b' && run.arm === 'split') {
      run.e2eMs = 1200;
    }
  }
  const result = validateMeasureReport(report);
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.equal(result.computedVerdicts.benefit, 'FAIL');
});

test('R3 frozen cohort: report edits cannot swap sessions or expand the stopping rule', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  assert.equal(validateMeasureReport(report, {...FROZEN_PLAN, seed: undefined}).issues
    .some(i => i.code === 'preregistration-invalid' && i.field.endsWith('.seed')), true);
  report.design.confirmation.sessions[1].sessionId = 'sess-other';
  for (const run of report.runs) {
    if (run.sessionId === 'sess-b') run.sessionId = 'sess-other';
  }
  assert.ok(codes(report).includes('preregistration-invalid'));

  const expanded = targetReport(winRuns().filter(run => run.partition !== 'confirmation'));
  for (const workload of WORKLOADS) {
    for (const [sessionId, startMinute] of [['sess-a', 120], ['sess-b', 180]]) {
      expanded.runs.push(...makeRuns({sessionId, startMinute, pairs: 13,
        ratio: 0.8, workloadId: workload.id}));
    }
  }
  assert.ok(codes(expanded).includes('confirmation-overfilled'));
});

test('R3 KV: invalid capacity or dimensions cannot hide oversized live weights', () => {
  const report = targetReport(winRuns());
  assert.equal(validateMeasureReport(report).computedVerdicts.benefit, 'PASS');
  report.memory.budget.wasmMode = 'wasm32';
  report.memory.budget.weightsLiveBytes = 5_592_217_984;
  for (const [slots, layers] of [[-4096, 28], [0, 28], [4096, -28],
    [4096, '28'], [4096, 1.5], [Number.MAX_SAFE_INTEGER, 28]]) {
    report.memory.slots = slots;
    report.memory.shape.layers = layers;
    report.memory.budget.kvBytes = kvCacheBytes(report.memory.shape, slots);
    const result = validateMeasureReport(report);
    assert.ok(result.issues.some(i => i.code === 'memory-kv-mismatch'), `${slots}/${layers}`);
    assert.ok(result.issues.some(i => i.code === 'wasm32-addressability'), `${slots}/${layers}`);
  }
});

test('staging and weights budget lines need a number or an unknowns reason', () => {
  const staging = targetReport(winRuns());
  staging.memory.budget.stagingPeakBytes = null;
  const stagingResult = validateMeasureReport(staging);
  assert.ok(stagingResult.issues.some((i) => i.code === 'memory-unknown-unexplained'));
  assert.notEqual(stagingResult.computedVerdicts.benefit, 'PASS');
  const weights = targetReport(winRuns());
  weights.memory.budget.weightsLiveBytes = -1;
  assert.ok(validateMeasureReport(weights).issues
    .some((i) => i.code === 'memory-budget-invalid'));
  const explained = targetReport(winRuns());
  explained.memory.budget.stagingPeakBytes = null;
  explained.memory.unknowns.push({field: 'stagingPeakBytes', reason: 'staging not observable'});
  assert.equal(validateMeasureReport(explained).computedVerdicts.benefit, 'PASS');
});

test('reject zone-less study freezes and pilot times in every locale', () => {
  for (const field of ['plan', 'tolerance', 'pilot', 'warmup']) {
    const report = targetReport(winRuns());
    const plan = {...FROZEN_PLAN};
    if (field === 'plan') {
      plan.frozenAt = plan.frozenAt.slice(0, -1);
      report.design.confirmation.preregistration.frozenAt = plan.frozenAt;
    } else if (field === 'tolerance') {
      const freeze = report.correctness.toleranceFreeze;
      freeze.frozenAt = freeze.frozenAt.slice(0, -1);
    } else {
      for (const run of report.runs) {
        if (run.partition === field) run.startedAt = run.startedAt.slice(0, -1);
      }
    }
    const result = validateMeasureReport(report, plan);
    assert.notEqual(result.computedVerdicts.benefit, 'PASS', field);
  }
});

test('surplus screen rows cannot hide invalid timing metadata', () => {
  for (const patch of [
    {startedAt: '2026-12-13T01:00:00.000', e2eMs: 7200000},
    {startedAt: null}, {e2eMs: -1}, {e2eMs: null},
    {hostId: 'wrong-host'}, {recordType: 'other'},
  ]) {
    const report = targetReport(winRuns());
    Object.assign(report.runs.find(run => run.partition === 'warmup'), patch);
    const result = validateMeasureReport(report);
    assert.notEqual(result.computedVerdicts.benefit, 'PASS', JSON.stringify(patch));
    assert.ok(result.issues.some(i => i.code === 'invalid-run'));
  }
});
