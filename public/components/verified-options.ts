import type { ThinkingMode } from './thinking-options.ts';

// Verified inference evidence, fail-closed. A configuration shows the
// badge only when a shipped, reviewed registry entry matches its exact
// identity and carries structured, hashed evidence references plus
// performance measured against its own recorded thresholds. Unsigned
// local storage is never evidence: there is no instrumented producer,
// so the registry ships empty until reviewed reference evidence exists.
// Configuration identity is never synthesized from the requested
// backend: the effective backend/device class and the observed
// artifact/tokenizer/template hashes must be explicitly recorded by
// an instrumented producer and equal the expected hashes, and the
// requested backend must equal the observed effective backend, or
// nothing qualifies. The app has no such observed producer, so the
// live UI badge is never fulfilled today.
export interface SamplerIdentity {
  readonly temp: number;
  readonly top_p: number;
  readonly max_tokens: number;
  readonly seed: number;
}

export interface ConfigurationIdentity {
  readonly modelId: string;
  readonly repo: string;
  readonly revision: string;
  readonly artifactSha256: string;
  readonly templateSha256: string;
  readonly quantization: string;
  readonly runtimeName: string;
  readonly runtimeVersion: string;
  readonly requestedBackend: string;
  readonly backend: string;
  readonly deviceClass: string;
  readonly tokenizerSha256: string;
  readonly observedArtifactSha256: string;
  readonly observedTemplateSha256: string;
  readonly observedTokenizerSha256: string;
  readonly task: string;
  readonly contextTokens: number;
  readonly sampler: SamplerIdentity;
  readonly thinkingMode: ThinkingMode;
}

export type EvidenceReferenceKind =
  | 'publisher-guidance'
  | 'template-stop'
  | 'generation'
  | 'generation-followup'
  | 'prompt-token-ids'
  | 'effective-sampler'
  | 'held-out-seed'
  | 'backend-fallback-check'
  | 'independent-replay'
  | 'artifact-identity'
  | 'performance';

export interface ProtocolEvidence {
  readonly name: string;
  readonly sha256: string;
  readonly methodSha256: string;
}

// Authoritative method pin: full SHA-256 of the adjacent
// inference-method.md the skill was supplied alongside. Recorded
// alongside the installed-skill pin so either file drifting fails
// closed until evidence is re-reviewed.
export const CONFIGURING_LOCAL_INFERENCE_METHOD_SHA256 =
  '074af41e0ef25345c72bb8a9bf735730006d48a626c13fce8cffafc26756dc53';

// The mandatory verification protocol, pinned by name and SHA-256 of
// the configuring-local-inference skill file. An entry recorded under
// any other protocol (or an updated skill file) fails validation
// until reviewed evidence is re-recorded against the new pin.
export const CONFIGURING_LOCAL_INFERENCE_PROTOCOL: ProtocolEvidence = {
  name: 'configuring-local-inference',
  sha256:
    '821b6db04f001183d44c229f3ceafcda2fb1b509cde39365fe2941d6136b83c0',
  methodSha256: CONFIGURING_LOCAL_INFERENCE_METHOD_SHA256,
};

export interface EvidenceReference {
  readonly kind: EvidenceReferenceKind;
  readonly uri: string;
  readonly sha256: string;
  readonly recordedAt: string;
}

export interface PerformanceThresholds {
  readonly maxTtftMs: number;
  readonly minPromptTokensPerSecond: number;
  readonly minDecodeTokensPerSecond: number;
  readonly minStabilityRuns: number;
}

export interface PerformanceEvidence {
  readonly reference: EvidenceReference;
  readonly origin: 'local' | 'reference';
  readonly deviceClass: string;
  readonly ttftMs: number;
  readonly promptTokensPerSecond: number;
  readonly decodeTokensPerSecond: number;
  readonly stabilityRuns: number;
  readonly thresholds: PerformanceThresholds;
}

export interface VerifiedEvidence {
  readonly identity: ConfigurationIdentity;
  readonly protocol: ProtocolEvidence;
  readonly validUntil: string;
  readonly references: readonly EvidenceReference[];
  readonly performance: PerformanceEvidence;
}

const requiredReferenceKinds: readonly EvidenceReferenceKind[] = [
  'publisher-guidance',
  'template-stop',
  'generation',
  'generation-followup',
  'prompt-token-ids',
  'effective-sampler',
  'held-out-seed',
  'backend-fallback-check',
  'independent-replay',
  'artifact-identity',
];

// Empty today: no entry may be added without an instrumented producer
// run, hashed artifacts for every required reference, and measured
// performance passing the thresholds recorded in the entry itself.
export const REVIEWED_EVIDENCE: readonly VerifiedEvidence[] = [];

function parseProtocol(value: unknown): ProtocolEvidence | undefined {
  if (!isRecord(value)) return undefined;
  const { name, sha256, methodSha256 } = value;
  if (name !== CONFIGURING_LOCAL_INFERENCE_PROTOCOL.name ||
    sha256 !== CONFIGURING_LOCAL_INFERENCE_PROTOCOL.sha256 ||
    methodSha256 !== CONFIGURING_LOCAL_INFERENCE_METHOD_SHA256) {
    return undefined;
  }
  return {
    name: CONFIGURING_LOCAL_INFERENCE_PROTOCOL.name,
    sha256: CONFIGURING_LOCAL_INFERENCE_PROTOCOL.sha256,
    methodSha256: CONFIGURING_LOCAL_INFERENCE_METHOD_SHA256,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null &&
    !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
}

function dateTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

function positiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function parseSampler(value: unknown): SamplerIdentity | undefined {
  if (!isRecord(value)) return undefined;
  const { temp, top_p, max_tokens, seed } = value;
  if (typeof temp !== 'number' || !Number.isFinite(temp) ||
    temp < 0 || temp > 2) return undefined;
  if (typeof top_p !== 'number' || !Number.isFinite(top_p) ||
    top_p <= 0 || top_p > 1) return undefined;
  if (!Number.isSafeInteger(max_tokens) ||
    typeof max_tokens !== 'number' || max_tokens <= 0) {
    return undefined;
  }
  if (!Number.isSafeInteger(seed) || typeof seed !== 'number') {
    return undefined;
  }
  return { temp, top_p, max_tokens, seed };
}

function parseIdentity(
  value: unknown,
): ConfigurationIdentity | undefined {
  if (!isRecord(value)) return undefined;
  const {
    modelId, repo, revision, artifactSha256, templateSha256,
    quantization, runtimeName, runtimeVersion, requestedBackend,
    backend, deviceClass, tokenizerSha256, observedArtifactSha256,
    observedTemplateSha256, observedTokenizerSha256, task,
    contextTokens, thinkingMode, sampler: rawSampler,
  } = value;
  if (!isNonEmptyString(modelId) || !isNonEmptyString(repo) ||
    !isNonEmptyString(revision) ||
    !isNonEmptyString(runtimeName) ||
    !isNonEmptyString(runtimeVersion) ||
    !isNonEmptyString(requestedBackend) ||
    !isNonEmptyString(backend) ||
    !isNonEmptyString(deviceClass) ||
    !isNonEmptyString(task) ||
    !isNonEmptyString(quantization)) {
    return undefined;
  }
  if (!isSha256(artifactSha256) || !isSha256(templateSha256) ||
    !isSha256(tokenizerSha256) ||
    !isSha256(observedArtifactSha256) ||
    !isSha256(observedTemplateSha256) ||
    !isSha256(observedTokenizerSha256)) {
    return undefined;
  }
  // Observed placement/hashes must equal what was requested and
  // expected; a fallback or mismatched load is never evidence.
  if (requestedBackend !== backend ||
    observedArtifactSha256 !== artifactSha256 ||
    observedTemplateSha256 !== templateSha256 ||
    observedTokenizerSha256 !== tokenizerSha256) {
    return undefined;
  }
  if (!Number.isSafeInteger(contextTokens) ||
    typeof contextTokens !== 'number' || contextTokens <= 0) {
    return undefined;
  }
  if (thinkingMode !== 'default' && thinkingMode !== 'on' &&
    thinkingMode !== 'off') {
    return undefined;
  }
  const sampler = parseSampler(rawSampler);
  if (!sampler) return undefined;
  return {
    modelId,
    repo,
    revision,
    artifactSha256,
    templateSha256,
    quantization,
    runtimeName,
    runtimeVersion,
    requestedBackend,
    backend,
    deviceClass,
    tokenizerSha256,
    observedArtifactSha256,
    observedTemplateSha256,
    observedTokenizerSha256,
    task,
    contextTokens,
    sampler,
    thinkingMode,
  };
}

function parseReference(
  value: unknown,
): EvidenceReference | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, uri, sha256, recordedAt } = value;
  const parsedKind: EvidenceReferenceKind | undefined =
    kind === 'publisher-guidance' ? 'publisher-guidance'
    : kind === 'template-stop' ? 'template-stop'
    : kind === 'generation' ? 'generation'
    : kind === 'generation-followup' ? 'generation-followup'
    : kind === 'prompt-token-ids' ? 'prompt-token-ids'
    : kind === 'effective-sampler' ? 'effective-sampler'
    : kind === 'held-out-seed' ? 'held-out-seed'
    : kind === 'backend-fallback-check' ? 'backend-fallback-check'
    : kind === 'independent-replay' ? 'independent-replay'
    : kind === 'artifact-identity' ? 'artifact-identity'
    : kind === 'performance' ? 'performance'
    : undefined;
  if (!parsedKind || !isNonEmptyString(uri) || !isSha256(sha256) ||
    typeof recordedAt !== 'string' ||
    dateTime(recordedAt) === undefined) {
    return undefined;
  }
  return { kind: parsedKind, uri, sha256, recordedAt };
}

function parsePerformance(
  value: unknown, deviceClass: string,
): PerformanceEvidence | undefined {
  if (!isRecord(value)) return undefined;
  const reference = parseReference(value.reference);
  if (!reference || reference.kind !== 'performance') return undefined;
  if (value.origin !== 'local' && value.origin !== 'reference') {
    return undefined;
  }
  if (value.deviceClass !== deviceClass) return undefined;
  if (!positiveFinite(value.ttftMs) ||
    !positiveFinite(value.promptTokensPerSecond) ||
    !positiveFinite(value.decodeTokensPerSecond)) {
    return undefined;
  }
  if (!Number.isSafeInteger(value.stabilityRuns) ||
    typeof value.stabilityRuns !== 'number' ||
    value.stabilityRuns < 1) {
    return undefined;
  }
  if (!isRecord(value.thresholds)) return undefined;
  const thresholds = value.thresholds;
  if (!positiveFinite(thresholds.maxTtftMs) ||
    !positiveFinite(thresholds.minPromptTokensPerSecond) ||
    !positiveFinite(thresholds.minDecodeTokensPerSecond) ||
    !Number.isSafeInteger(thresholds.minStabilityRuns) ||
    typeof thresholds.minStabilityRuns !== 'number' ||
    thresholds.minStabilityRuns < 1) {
    return undefined;
  }
  if (value.ttftMs > thresholds.maxTtftMs ||
    value.promptTokensPerSecond <
      thresholds.minPromptTokensPerSecond ||
    value.decodeTokensPerSecond <
      thresholds.minDecodeTokensPerSecond ||
    value.stabilityRuns < thresholds.minStabilityRuns) {
    return undefined;
  }
  return {
    reference,
    origin: value.origin,
    deviceClass,
    ttftMs: value.ttftMs,
    promptTokensPerSecond: value.promptTokensPerSecond,
    decodeTokensPerSecond: value.decodeTokensPerSecond,
    stabilityRuns: value.stabilityRuns,
    thresholds: {
      maxTtftMs: thresholds.maxTtftMs,
      minPromptTokensPerSecond:
        thresholds.minPromptTokensPerSecond,
      minDecodeTokensPerSecond:
        thresholds.minDecodeTokensPerSecond,
      minStabilityRuns: thresholds.minStabilityRuns,
    },
  };
}

export function validateVerifiedEvidence(
  value: unknown,
): VerifiedEvidence | undefined {
  if (!isRecord(value)) return undefined;
  const identity = parseIdentity(value.identity);
  if (!identity) return undefined;
  const protocol = parseProtocol(value.protocol);
  if (!protocol) return undefined;
  if (!isNonEmptyString(value.validUntil)) return undefined;
  const validUntil = dateTime(value.validUntil);
  if (validUntil === undefined) return undefined;
  const rawReferences: unknown = value.references;
  if (!isUnknownArray(rawReferences)) return undefined;
  const references: EvidenceReference[] = [];
  for (const item of rawReferences) {
    const reference = parseReference(item);
    if (!reference) return undefined;
    const recorded = dateTime(reference.recordedAt);
    if (recorded === undefined || recorded > validUntil) {
      return undefined;
    }
    references.push(reference);
  }
  const kinds = new Set(references.map(({ kind }) => kind));
  if (!requiredReferenceKinds.every(kind => kinds.has(kind))) {
    return undefined;
  }
  // Follow-up and independent replay happen after the generation
  // they corroborate; earlier timestamps cannot attest to it.
  const recordedOf = (kind: EvidenceReferenceKind): number | undefined => {
    const found = references.find(ref => ref.kind === kind);
    return found ? dateTime(found.recordedAt) : undefined;
  };
  const generationAt = recordedOf('generation');
  const followupAt = recordedOf('generation-followup');
  const replayAt = recordedOf('independent-replay');
  if (generationAt === undefined || followupAt === undefined ||
    replayAt === undefined || followupAt < generationAt ||
    replayAt < generationAt) {
    return undefined;
  }
  const performance = parsePerformance(
    value.performance, identity.deviceClass);
  if (!performance) return undefined;
  const perfRecorded = dateTime(performance.reference.recordedAt);
  if (perfRecorded === undefined || perfRecorded > validUntil) {
    return undefined;
  }
  return {
    identity,
    protocol,
    validUntil: value.validUntil,
    references,
    performance,
  };
}

function sameIdentity(
  left: ConfigurationIdentity, right: ConfigurationIdentity,
): boolean {
  return left.modelId === right.modelId &&
    left.repo === right.repo &&
    left.revision === right.revision &&
    left.artifactSha256 === right.artifactSha256 &&
    left.templateSha256 === right.templateSha256 &&
    left.quantization === right.quantization &&
    left.runtimeName === right.runtimeName &&
    left.runtimeVersion === right.runtimeVersion &&
    left.requestedBackend === right.requestedBackend &&
    left.backend === right.backend &&
    left.deviceClass === right.deviceClass &&
    left.tokenizerSha256 === right.tokenizerSha256 &&
    left.observedArtifactSha256 === right.observedArtifactSha256 &&
    left.observedTemplateSha256 === right.observedTemplateSha256 &&
    left.observedTokenizerSha256 === right.observedTokenizerSha256 &&
    left.task === right.task &&
    left.contextTokens === right.contextTokens &&
    left.thinkingMode === right.thinkingMode &&
    left.sampler.temp === right.sampler.temp &&
    left.sampler.top_p === right.sampler.top_p &&
    left.sampler.max_tokens === right.sampler.max_tokens &&
    left.sampler.seed === right.sampler.seed;
}

export function verifiedEvidenceFor(
  identity: ConfigurationIdentity,
  registry: readonly unknown[] = REVIEWED_EVIDENCE,
  now: Date = new Date(),
): VerifiedEvidence | undefined {
  const checked = parseIdentity(identity);
  if (!checked || !Number.isFinite(now.getTime())) return undefined;
  for (const entry of registry) {
    const evidence = validateVerifiedEvidence(entry);
    if (!evidence) continue;
    const validUntil = dateTime(evidence.validUntil);
    if (validUntil === undefined || validUntil < now.getTime()) {
      continue;
    }
    const recordedTimes = [
      ...evidence.references.map(({ recordedAt }) =>
        dateTime(recordedAt)),
      dateTime(evidence.performance.reference.recordedAt),
    ];
    if (recordedTimes.some(time =>
      time === undefined || time > now.getTime())) {
      continue;
    }
    if (sameIdentity(evidence.identity, checked)) return evidence;
  }
  return undefined;
}

export interface CatalogIdentitySource {
  readonly id: string;
  readonly url?: string;
  readonly artifactSha256?: string;
  readonly templateSha256?: string;
  readonly quantization?: string;
  readonly contextTokens: number;
}

export interface ConfigurationIdentityParts {
  // Explicitly observed effective placement and loaded
  // artifact/tokenizer/template hashes from instrumented execution.
  // All are required; a merely requested backend proves nothing and
  // is never accepted here. observedBackend must equal
  // requestedBackend, and the observed hashes must equal the
  // catalog expectations, or no identity is produced.
  readonly requestedBackend?: string;
  readonly observedBackend?: string;
  readonly observedDeviceClass?: string;
  readonly runtimeName?: string;
  readonly runtimeVersion?: string;
  readonly observedArtifactSha256?: string;
  readonly observedTemplateSha256?: string;
  readonly observedTokenizerSha256?: string;
  readonly thinkingMode: ThinkingMode;
  readonly sampler: SamplerIdentity;
  readonly task?: string;
}

export function configurationIdentityFor(
  source: CatalogIdentitySource,
  parts: ConfigurationIdentityParts,
): ConfigurationIdentity | undefined {
  if (!isNonEmptyString(source.url) ||
    !isSha256(source.artifactSha256) ||
    !isSha256(source.templateSha256) ||
    !isNonEmptyString(source.quantization)) {
    return undefined;
  }
  const urlPattern = '^https:\\/\\/huggingface\\.co\\/([^/]+\\/[^/]+)' +
    '\\/resolve\\/([0-9a-f]{40})\\/[^/]+$';
  const match = new RegExp(urlPattern, 'u').exec(source.url);
  const repo = match?.[1];
  const revision = match?.[2];
  if (!isNonEmptyString(repo) || !isNonEmptyString(revision)) {
    return undefined;
  }
  const {
    requestedBackend, observedBackend, observedDeviceClass,
    runtimeName, runtimeVersion, observedArtifactSha256,
    observedTemplateSha256, observedTokenizerSha256,
  } = parts;
  if (!isNonEmptyString(requestedBackend) ||
    !isNonEmptyString(observedBackend) ||
    !isNonEmptyString(observedDeviceClass) ||
    !isNonEmptyString(runtimeName) ||
    !isNonEmptyString(runtimeVersion)) {
    return undefined;
  }
  if (!isSha256(observedArtifactSha256) ||
    !isSha256(observedTemplateSha256) ||
    !isSha256(observedTokenizerSha256)) {
    return undefined;
  }
  if (requestedBackend !== observedBackend ||
    observedArtifactSha256 !== source.artifactSha256 ||
    observedTemplateSha256 !== source.templateSha256) {
    return undefined;
  }
  const sampler = parseSampler(parts.sampler);
  if (!sampler) return undefined;
  if (!Number.isSafeInteger(source.contextTokens) ||
    source.contextTokens <= 0) {
    return undefined;
  }
  return {
    modelId: source.id,
    repo,
    revision,
    artifactSha256: source.artifactSha256,
    templateSha256: source.templateSha256,
    quantization: source.quantization,
    runtimeName,
    runtimeVersion,
    requestedBackend,
    backend: observedBackend,
    deviceClass: observedDeviceClass,
    tokenizerSha256: observedTokenizerSha256,
    observedArtifactSha256,
    observedTemplateSha256,
    observedTokenizerSha256,
    task: parts.task ?? 'chat',
    contextTokens: source.contextTokens,
    sampler,
    thinkingMode: parts.thinkingMode,
  };
}
