import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export const CANARIES = ['cutHiddenStatePerturbation', 'kvSuffixCorruption', 'headInputCorruption'];
export const CORRECTNESS_TAPS = {
  cutIntermediate: 'cut', kvSuffix: 'kv', logits: 'logits', fullBlock: 'fullBlock',
};
export const OFFLINE_EVENTS = [
  'provisioned', 'browserClosed', 'disconnected', 'networkDisabled', 'relaunchedViaEntry',
  'localModelUsed', 'promptAnswered', 'followUpSameConversation', 'stopped', 'freshConversation',
];

export function isId(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function isSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function matchesFields(raw, expected) {
  return raw != null && Object.entries(expected).every(([key, value]) => isDeepStrictEqual(raw[key], value));
}

// Hash the settings recorded by the collector, independent of JSON key order.
export function configurationSha256(settings) {
  const ordered = value => Array.isArray(value) ? value.map(ordered)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
  return createHash('sha256').update(JSON.stringify(ordered(settings))).digest('hex');
}

export function outcomeArtifactShas(report) {
  const {disabledEngine, forcedFallback, corruptedInput, canaries} = report?.controls ?? {};
  const {reference, checks} = report?.correctness ?? {};
  const {overlapEvidence, capacityEvidence, offlineEvidence} = report ?? {};
  return new Set([
    disabledEngine?.positiveRefId, disabledEngine?.zeroedRefId, forcedFallback?.refId, corruptedInput?.refId,
    ...CANARIES.map(name => canaries?.[name]?.refId), reference?.refId,
    ...Object.keys(CORRECTNESS_TAPS).map(name => checks?.[name]?.refId), checks?.greedyNextToken?.refId,
    overlapEvidence?.rawRefs?.[0], overlapEvidence?.fusedBlockRef,
    capacityEvidence?.rawRefs?.[0], offlineEvidence?.rawRefs?.[0],
  ].filter(isSha));
}

export function disabledEngineBound(positive, zeroed, engines, correlationRefs, workloads) {
  return positive?.recordType === 'disabled-engine' && zeroed?.recordType === 'disabled-engine'
    && positive.enabled === true && zeroed.enabled === false
    && engines.has(positive.engine) && zeroed.engine === positive.engine
    && workloads.some(workload => workload.id === positive.workloadId)
    && isId(positive.promptId) && matchesFields(zeroed, {workloadId: positive.workloadId, promptId: positive.promptId})
    && correlationRefs.has(positive.correlationRef)
    && isId(zeroed.correlationRef) && zeroed.correlationRef !== positive.correlationRef
    && Number.isSafeInteger(positive.substantiveCount) && positive.substantiveCount > 0
    && zeroed.substantiveCount === 0 && zeroed.hybridLabel === false
    && (zeroed.outcome === 'clean-refusal' || zeroed.outcome === 'correct-single-engine');
}

export function canaryDetected(raw, name) {
  if (!matchesFields(raw, {recordType: 'provenance-canary', name})) return false;
  if (name === 'cutHiddenStatePerturbation') return raw.outputChanged === true && raw.referencePredictionMatched === true;
  if (name === 'headInputCorruption') return raw.headMismatchDetected === true;
  return [raw.injectedLayer, raw.injectedIndex].every(n => Number.isSafeInteger(n) && n >= 0)
    && raw.detectedLayer === raw.injectedLayer && raw.detectedIndex === raw.injectedIndex;
}

export function overlapBound(raw, fused) {
  if (raw?.recordType !== 'parallel-projections' || fused?.recordType !== 'fused-block'
    || !isId(raw.comparisonId) || !isId(raw.completionPoint)
    || !matchesFields(fused, {comparisonId: raw.comparisonId, completionPoint: raw.completionPoint, synchronized: true})
    || !Number.isFinite(fused.elapsedMs) || fused.elapsedMs <= 0
    || !Array.isArray(raw.projections) || raw.projections.length !== 2
    || !Number.isFinite(raw.completedMs)) return false;
  const [a, b] = raw.projections;
  return [a, b].every(p => p && ['igpu', 'npu', 'cpu'].includes(p.engine)
    && [p.startMs, p.endMs, p.joinMs].every(Number.isFinite)
    && p.startMs >= 0 && p.startMs < p.endMs && p.endMs <= p.joinMs && p.joinMs <= raw.completedMs)
    && a.engine !== b.engine && Math.max(a.startMs, b.startMs) < Math.min(a.endMs, b.endMs);
}

function capacityConfigurationBound(arm) {
  if (!arm) return false;
  const {modelId, modelSha256, modelBytes, contextTokens, workloadRef, precision,
    configuration, configurationSha256: digest} = arm;
  const engines = configuration?.engines;
  return isId(configuration?.runtime) && Array.isArray(engines) && engines.length > 0
    && engines.every(engine => ['cpu', 'igpu', 'npu'].includes(engine))
    && new Set(engines).size === engines.length
    && digest === configurationSha256({
      modelId, modelSha256, modelBytes, contextTokens, workloadRef, precision, configuration,
    });
}

export function capacityBound(raw, block, frozen) {
  const {split, bestSingle} = raw ?? {};
  if (!frozen?.model || !frozen.arms?.split || !frozen.arms?.control || !frozen.placement) return false;
  const {arms, placement} = frozen;
  const {id, format, tokenizerId, tokenizerSha256, fileSha256, fileBytes, contextTokens, precision,
    ...modelSettings} = frozen.model;
  const controlEngines = [arms.control.engine];
  return raw?.recordType === 'capacity-comparison' && isId(block.modelId) && isId(block.workloadRef)
    && Number.isSafeInteger(block.contextTokens) && block.contextTokens > 0
    && matchesFields(split, {modelId: block.modelId, contextTokens: block.contextTokens,
      workloadRef: block.workloadRef, outcome: 'completed', tokensPerSec: block.achievedSpeedTokensPerSec})
    && isSha(split.modelSha256) && ['weights', 'compute', 'kv'].every(key => isId(split.precision?.[key]))
    && isDeepStrictEqual(split.precision, precision)
    && Number.isSafeInteger(split.modelBytes) && split.modelBytes > 0
    && Number.isSafeInteger(fileBytes) && fileBytes > 0
    && Number.isSafeInteger(contextTokens) && contextTokens > 0
    && (split.modelSha256 !== fileSha256 || split.modelBytes === fileBytes)
    && (split.modelBytes > fileBytes || split.contextTokens > contextTokens)
    && capacityConfigurationBound(split) && capacityConfigurationBound(bestSingle)
    && isDeepStrictEqual(split.configuration, {...arms.split, placement, modelSettings})
    && isDeepStrictEqual(bestSingle.configuration, {engines: controlEngines, ...arms.control, modelSettings})
    && isDeepStrictEqual(bestSingle.configuration.engines, controlEngines)
    && split.configuration.engines.length >= 2
    && Array.isArray(split.observedSubstantiveEngines)
    && split.observedSubstantiveEngines.length === split.configuration.engines.length
    && split.configuration.engines.every(engine => split.observedSubstantiveEngines.includes(engine))
    && matchesFields(bestSingle, {modelId: split.modelId, modelSha256: split.modelSha256,
      contextTokens: split.contextTokens, workloadRef: split.workloadRef, precision: split.precision,
      modelBytes: split.modelBytes,
      outcome: 'capacity-limited'});
}

export function offlineBound(raw) {
  return raw?.recordType === 'offline-sequence' && isDeepStrictEqual(raw.events, OFFLINE_EVENTS)
    && Array.isArray(raw.postDisconnectRequests) && raw.postDisconnectRequests.every(request =>
      isId(request?.url) && typeof request.required === 'boolean'
      && (['cache-storage', 'opfs', 'same-origin-service-worker'].includes(request.source)
        || (request.source === 'external' && request.required === false)));
}
