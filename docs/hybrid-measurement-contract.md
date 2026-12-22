# Tabrun hybrid measurement contract

Use canonical UTC timestamps with milliseconds and a trailing Z for all freezes, calibration records, warmups, pilot runs, correctness checks and confirmation runs.

Status: `tabrun-measure/v1`, contract version `1.4` pending re-approval
and freeze. The director approved the previous contract with seven mandatory corrections
(TOPS arithmetic, p-value wording, primary estimand, pilot/underfilled
confirmation caps, corroborated attribution, resolvable evidence refs,
mechanics-only fixtures), plus v1.1 corrections (verified file refs,
per-engine evidence, substantive-kind allowlist, freeze grounding,
complete offline sequence, per-session-workload confirmation counting,
expected order from seed, zero-baseline rejection), plus v1.2 corrections
(validity gates every PASS, per-workload confirmation counting with
missing workloads underfilled, verified correctness refs for the
reference and every check, strict freeze/preregistration chronology,
seeded-shuffle AB/BA with arm-timestamp enforcement, streaming CLI
provenance hashing), plus v1.3 corrections from independent review
(M-C1…M-C6: validator-enforced five-pair floor, per-run raw-record
binding with exact-duplicate detection, counted pilot/warmup records,
analysis completeness fields, all-lines budget validation, degenerate
half-width rejection). Version 1.4 binds attribution, the AB/BA seed and
confirmation session IDs to verified collector files, enforces the
preregistered cohort and pair count, and rejects invalid KV capacity.
The pending revision also binds collector outcomes, freezes the confirmation
schedule and configurations, makes the bootstrap independent of row order,
binds capacity arm configurations, and requires correctness results before
confirmation.

Chronology (exact): the initial draft of this contract was written before
placement or device instrumentation and reviewed against the approved
acceptance controls. Director approval with the seven mandatory
corrections landed afterwards, during development and before any owner
instrumentation was finalized. No target-device outputs had been inspected
when the corrections were applied, and this final freeze (contract version
1.0 at the measure commit, bumped to 1.3 by the corrections above, still
before any target or confirmation run; the independent review of the
v1.2 snapshot was apparatus-only and no target-device outputs existed
or were inspected) precedes all target and
confirmation runs. The freeze record (this
file's SHA-256 plus the fixture manifest SHA-256, as observed output) lives
in `evidence/measure/STATUS.md`; any later change bumps the contract minor
version and re-approves before held-out runs.

Companion designs (read, not superseded): the hybrid brief
(`sol-hybrid/brief.md` §§1–5), the approved acceptance controls
(`sol-hybrid/evidence/verify/acceptance-controls.md`, gates G-ATTR…
G-OVL), and the frozen V-projection rules (`tools/vprobe/COMPARISON-RULES.md`).

## 1. Scope and current phase

Target acceptance machine: Core Ultra 7 265U laptop, 32 GB. It is currently
unavailable, so the dual-device pipeline is STOPPED. Until target evidence
exists, only three kinds of runs are in scope:

- standalone per-engine capability/control probes (device lane, guided probe
  with sanitized JSON export);
- the Linux WASM V-projection control (`tools/vprobe`, repeat=2, device lane
  holds the sole heavy lease);
- placement cache-identity mechanics (placement lane; no Hybrid UI until
  attribution proof exists).

Reference laptop (i7-12700H, RTX 3060, no NPU) and this workstation produce
**mechanics evidence only**. Mechanics results can debug the harness; they
cannot close any target gate. The prior `sol-fix` observer-close and
preparation lanes stay independent; their startup numbers are not hybrid
evidence and are not reused here.

No claim in this contract predicts speed from hardware ratings. Intel
rates the iGPU at 8 and the NPU at 12 peak INT8 TOPS; the 24 overall
figure includes the CPU. These are INT8 hardware ratings: INT4 weights,
FP16 arithmetic and serial decode do not establish any sustained INT8
rate, and ratings are never added or extrapolated into a tokens/s
prediction.

## 2. Verdicts: six claims, never folded together

Every report carries six verdicts. Each is `PASS`, `FAIL`, `BLOCKED`,
`INCONCLUSIVE`, or `UNKNOWN`.

| Verdict | Claim | PASS needs |
|---|---|---|
| `heterogeneous` | ≥2 physical engines perform substantive model math for the same answer | target host + attributed substantive ops on ≥2 engines (G-ATTR) + placement proven (G-PLACE) + correctness gate passed (G-BLOCK) |
| `igpuNpu` | iGPU **and** NPU both do model math in one generation | `heterogeneous` conditions with observed engines exactly including `igpu` and `npu` |
| `overlap` | concurrent execution, not just serial placement | parallel-projection runs measured including both joins against a fused block, common completion point (G-OVL) |
| `benefit` | a split is practically faster than the frozen control | §8 decision rule on held-out confirmation; calling the control the fastest correct unsplit or fastest usable app path also requires pilot selection evidence |
| `capacity` | a larger model/context completes where the best single-device config cannot | matched precision/model/context capacity run (§9) |
| `offline` | the full offline sequence works on target | §10 sequence complete on the 265U |

Rules that apply to all six:

- The validator **computes** verdicts from evidence fields and only ever
  downgrades a claim. A reporter-claimed `PASS` that the evidence does not
  support is an invalidating issue (`pass-claim-unsupported`), never a pass.
- Off-target (`sisyphus`, `other`, `unknown`) or `simulated`/`mechanics`
  evidence computes `BLOCKED` for every verdict. Claiming `PASS` there adds
  `pass-claim-on-simulated` and/or `pass-claim-off-target`.
- CPU+iGPU can pass `heterogeneous` and still leave `igpuNpu` open. Serial
  block placement never passes `overlap`.

## 3. Report format

One JSON report per campaign, schema `tabrun-measure/v1`. Raw per-run files
stay separate; the report references them by path + SHA-256 + byte count in
`provenance.rawRefs`. A report with no raw references is not evidence.

Top-level blocks (all required unless marked optional):

| Block | Contents |
|---|---|
| `schema`, `evidenceClass` | `tabrun-measure/v1`; `target` \| `mechanics` \| `simulated` |
| `host` | `{class: target-265u \| sisyphus \| other \| unknown, id, label}`; `id` is a stable, collector-recorded machine identifier (an opaque alias is enough) |
| `git`, `browser` | `sha` (commit), `buildHash`; browser name/version, `crossOriginIsolated` |
| `provenance` | `recordedAt`, collector id, `rawRefs[]` (path, sha256, bytes) |
| `model` | id, format (`gguf`/`onnx`), file SHA-256 + bytes, tokenizer id + SHA-256, precision `{weights, compute, kv}`, context tokens, batch, threads |
| `placement` | cuts `[{afterLayer, layers:[from,to]}]`, `cacheIdentityFields` (placement-owned names), head placement |
| `ops[]` | per-op attribution records (§4) |
| `controls` | §5 records |
| `correctness` | §6 records |
| `workloads[]` | exact contract workloads (§7) with prompt ids by partition |
| `design` | seed, warmups, pilot pairs, confirmation sessions + preregistration (§7) |
| `memory` | §9 budget |
| `runs[]` | per-run records (§7) |
| `analysis` | output of `analyze-pairs` (§8), or `null` with reason |
| `overlapEvidence`, `capacityEvidence`, `offlineEvidence` | optional evidence blocks for those verdicts (§10) |
| `verdictsClaimed` | reporter's six claims; validator compares against computed |

Catalogue facts this contract pins (from `public/model-catalog.js` at
`9ddfd9b`): 0.9B Q4 GGUF 666,184,064 bytes; 3.7B Q4 GGUF 3,156,598,144
bytes; 7B Q4 GGUF 5,592,217,984 bytes (5.21 GiB).

## 4. Attribution: requested is not observed

Each `ops[]` record: `{id, stage, kind, substantive, requestedEngine,
observedEngine, evidence:{kind, refId, sourceRecordId}, correlationRef, layers,
synchronized, ms:{submit, wait, total}}`.

- `observedEngine` ∈ `cpu | igpu | npu | gpu | unknown`. Generic `gpu` never
  counts as `igpu`. Default is `unknown`.
- A substantive op (model math contributing to the answer: matmul, linear,
  attention projection, MLP, head projection) with `observedEngine:
  unknown`, missing evidence, or evidence kind `none` raises
  `substantive-attribution-unknown`. Timing, a successful context request,
  and the absence of an error are **not** attribution evidence and are
  refused as evidence kinds.
- Accepted evidence kinds: `graph-device-telemetry`, `buffer-assignment`,
  `backend-counter`, `trace`. For each substantive op, `evidence.refId`
  names a UTF-8 NDJSON collector file by SHA-256 and `sourceRecordId`
  selects exactly one record in that file. The validator hashes the bytes
  it parses. It requires `recordType: "op-attribution"` and matching
  `sourceRecordId`, `evidenceKind`, `opId`, `opKind`, `stage`,
  `observedEngine`, `correlationRef`, and two inclusive `layers` bounds.
  `backend-counter` records also require `counterDelta`; `trace` records
  require `activeDurationNs` from the physical engine trace. Both values
  must be positive safe integers.
- Export these records from browser device assignments or physical
  instrumentation, not from report rows or end-to-end timing. Missing,
  duplicate, mismatched, or inactive records raise
  `attribution-record-invalid` if the file itself verifies. One file may
  contain both evidence classes, but the same record cannot serve as both.
  The digest binds the collector's record to the report; it does not
  authenticate the collector or its instrument.
- Kinds `tokenize`, `sampling`, `dispatch`, `io`, `sync`, `transfer` are
  never substantive. Claiming them substantive raises `substantive-misclaim`;
  a second engine carrying only those raises
  `no-second-engine-substantive-op`.
- A split claim needs the output head attributed separately
  (`stage: 'head'`), fed by the actual hidden state (§6 canaries).
- **PASS needs corroboration.** `heterogeneous`/`igpuNpu` PASS requires,
  on target, all of: browser graph telemetry (`graph-device-telemetry` or
  `buffer-assignment`), physical per-engine traces/counters
  (`backend-counter` or `trace`) covering substantive ops, one common
  `correlationRef` (answer/run id) on every attributed substantive op
  tying the engines to the same generation, and the §5 disabled-engine
  control. A single `graph.devices` reading alone can never PASS.
  Missing correlation raises `attribution-uncorrelated`; a missing
  evidence class raises `attribution-evidence-incomplete`.
- Two full model instances in parallel are not one pipeline and are refused
  as a placement.

## 5. Controls: missing or undetected invalidates acceptance

These are not optional garnishes. A missing, unexecuted, or undetected
control makes the whole report acceptance-invalid, however good the numbers
look.

| Control | Required record | Invalidating codes |
|---|---|---|
| Disabled-engine | `status: executed`, `positiveRefId` (engine counters > 0 with engine on), `zeroedRefId` (same workload, engine off, substantive counters = 0, run still correct on the declared single-engine path or cleanly refused, not labelled hybrid) | `control-missing`, `control-not-executed` |
| Forced fallback | `status: executed`; forced-off runs never increment hybrid counters or displays | `control-missing`, `control-not-executed` |
| Corrupted input (V-probe) | `status: detected`; the `int4corrupt` arm (both nibbles flipped, first 64 code bytes of V row 0) must FAIL vs the clean reference with `maxAbs > 0.05` | `negative-control-undetected` |
| Provenance canaries | `cutHiddenStatePerturbation`, `kvSuffixCorruption`, `headInputCorruption` each `{status: 'detected', refId}` with `refId` a verified provenance sha: perturbing the cut hidden state changes logits/next-token as the reference predicts; corrupting one KV-suffix element flags that layer/index; corrupting head input flags head output vs reference | `canary-missing`, `canary-undetected`, `evidence-ref-missing` |

Every device outcome record carries `hostClass`, `hostId`,
`splitConfigurationSha256`, and `controlConfigurationSha256`. This
applies to attribution rows, both disabled-engine records, fallback,
corrupted-input controls, canaries, all device correctness checks, both
overlap records, capacity comparisons, and offline sequences. Collectors
record the host and both configuration identities using the digest
recipe in §7, not by copying a report header. For a deliberate control
or capacity variant, these fields identify the baseline comparison
under test; record the variant and its outcome separately. The validator
matches the fields to `host.class`, `host.id`, and both frozen arms.
Missing or mismatched fields cannot support a PASS. Independent
reference runs and the tolerance freeze do not have to run on that host.
Hash verification checks file integrity and consistency, not the
authenticity of the machine identifier or the truth of collector data.

Control refs point to individual UTF-8 JSON collector objects with these
`recordType` values:

| `recordType` | Recorded outcome |
|---|---|
| `disabled-engine` | Two records share `engine`, `workloadId`, and `promptId`. The positive run has `enabled: true`, positive integer `substantiveCount`, and the attribution `correlationRef`. The disabled run has a distinct `correlationRef`, `enabled: false`, `substantiveCount: 0`, `hybridLabel: false`, and `outcome: correct-single-engine` or `clean-refusal`. |
| `forced-fallback` | `correlationRef`, `forcedOff: true`, `hybridCounterDelta: 0`, `hybridDisplayed: false`. |
| `vprobe-negative-control` | `arm: int4corrupt`, `outcome: fail`, finite `maxAbs > 0.05`. |
| `provenance-canary` | `name`, `modelSha256`, and the corresponding signal: `outputChanged` and `referencePredictionMatched`; matching non-negative `injectedLayer`/`detectedLayer` and `injectedIndex`/`detectedIndex`; or `headMismatchDetected`. |

Positive-before-absence (developing-software rule 2): every absence claim in
a test or report pairs with the positive run that triggered the behaviour
first (counters > 0 before counters = 0). The validator enforces the field
pairing; the stub check (`failed as expected` with code emptied to a no-op)
is recorded in the evidence for each new test file.

## 6. Correctness before performance, tolerances frozen before device output

Order is enforced: reproduce the normalized serial V discrepancy (raw and
normalized variants, corrupted control) → isolate the first divergent op
(`normed → v_pre → v_new → present_value`) → validate one complete single
production block with real weights, production precision and KV updates
against an independent reference → only then split, and only then time.

- **Independent reference.** `correctness.reference` names an implementation
  that shares no kernels or weight-unpacking path with the code under test
  (e.g. the float64 JS reference in `tools/vprobe/reference.mjs`).
  `independent: false` raises `reference-not-independent`. The reference
  carries a `refId`, and every check entry below is `{status: 'pass',
  refId}` (plain-string checks are invalid): all of these refs —
  reference, `cutIntermediate`, `kvSuffix`, `logits`, `fullBlock`,
  `greedyNextToken` — must resolve to verified JSON collector artifacts.
  An `independent-reference` record binds `id`, `independent`, and
  `modelSha256`. Each `correctness-check` record binds `name`,
  `modelSha256`, `referenceId`, `toleranceSha256`, `startedAt`, and
  `completedAt`. Use canonical UTC timestamps with milliseconds
  (`YYYY-MM-DDTHH:mm:ss.sssZ`) for both fields, `heldOutFirstDeviceAt`,
  and confirmation starts. `completedAt` cannot precede `startedAt`.
  Numerical checks record `tap` (`cut`, `kv`, `logits`, or `fullBlock`),
  a positive `comparedElements` count, and a finite `maxRatio` in [0, 1]
  evaluated under that freeze. The greedy record binds `promptSource`,
  `promptIds`, `exactCount`, and `total`, with one exact match per distinct
  prompt. Missing refs raise `evidence-ref-missing`; mismatched outcomes
  raise `evidence-record-invalid`.
- **Freeze first.** `correctness.toleranceFreeze` = `{artifactRef, sha256,
  frozenAt, inputPromptIds, tolerances, refGrounding}`. The artifact must
  resolve by path and digest and contain a `tolerance-freeze` JSON object
  with the same timestamp, input IDs, tolerances, and grounding as the
  report. `heldOutFirstDeviceAt` equals the earliest collector check
  start timestamp. The first confirmation arm starts strictly after the
  latest collector `completedAt`. `frozenAt` and
  `heldOutFirstDeviceAt` must parse as timestamps with `frozenAt`
  **strictly before** `heldOutFirstDeviceAt` — equality fails
  (else `tolerance-ungrounded` / `tolerance-freeze-after-device`), and
  freeze input ids must be disjoint from greedy and confirmation prompt
  ids (else `tolerance-input-overlap`).
- **No invented tolerances.** The only tolerance values this draft cites are
  the already-frozen V-probe values (fp16 `normed` atol 0.002 / rtol 0.01;
  `v_pre`/`v_new`/`present_value` atol 0.004 / rtol 0.01, each arm vs the
  float64 reference, `|actual−ref| <= atol + rtol|ref|`, pass iff
  `maxRatio <= 1`; exact-bit equality reported separately, never folded in).
  Logits, full-block, cut-intermediate and KV-suffix tolerances are **not**
  frozen here and must not be set by analogy to the V-probe numbers. Each
  such tap family needs its own freeze artifact grounded in held-out
  independent-reference runs (`refGrounding` with reference run refs),
  recorded before any held-out device output is inspected. The validator
  requires all four families (`fullBlock`, `cut`, `kv`, `logits`), each
  `{atol, rtol}` finite and non-negative, plus resolvable
  `refGrounding.referenceRunRefs` and a parallel `referenceRunSha256s`
  array in both report and artifact. These paths and digests name
  `independent-reference` records with `recordedAt` no later than the
  freeze and `promptIds` that together cover exactly the freeze inputs.
  Anything less raises
  `tolerance-ungrounded` (an empty freeze object included).
- **Required checks, contents level:** intermediate output at each cut
  (expected hidden row for the 0.9B ONNX shape: 1,536 FP16 elements = 3 KiB;
  32 rows = 96 KiB), per-layer KV suffixes, logits, deterministic
  next-token on fixed token histories. Exact greedy checks use a
  preselected high-margin prompt set chosen before device results; the
  fixture manifest carries those prompts with `expectedNextTokenId: null`
  and `marginStatus: 'pending-reference-freeze'` until the reference run
  grounds them — never invented. Fixture token-id prompts are
  mechanics-only: they cannot stand for tokenizer-valid natural-language
  or high-margin acceptance prompts, and greedy-token correctness sourced
  from fixtures is refused (`correctness-fixture-prompts` when
  `promptSource` is `fixture`). Those acceptance prompts stay BLOCKED
  pending a real tokenizer and the held-out reference freeze.
- Batched prefill stays out of production until separately validated.
  No throughput claim for any arm that failed numerical acceptance
  (numbers may be recorded, labelled failed).
- All unexplained disagreements stay visible in the report. None are
  silently dropped.

## 7. Workloads, design and run records

Exact workloads (validator refuses any other sizes with
`workload-size-mismatch`):

| id | prompt tokens | generated steps | capacity |
|---|---:|---:|---:|
| `w32x64` | 32 | 64 | 1,024 |
| `w512x64` | 512 | 64 | 1,024 |
| `w3968x128` | 3,968 | 128 | 4,096 |

Prompt/token fixtures are deterministic (`tools/measure/make-fixtures.mjs`):
seeded token-id sequences, SHA-256 per prompt, partitioned into `pilot`,
`confirmation`, `tolerance` and `correctness` sets with disjoint prompt ids.
Confirmation ids are assigned before any confirmation run. Random token
ids are mechanics fixtures only — not tokenizer-valid text, and never a
substitute for natural-language or high-margin acceptance prompts (§6).
Manifest verification checks all three workload dimensions in addition
to the token hash.

Design freeze (`design` block):

- Pilot screen: **2 warmup records** and **5 complete pilot pairs**
  minimum **per canonical workload, counted from run records** on
  target reports — `partition: 'warmup'` records and complete
  `partition: 'pilot'` split/control pairs (`pilot-warmups-insufficient`,
  `pilot-pairs-insufficient`). Each warmup and both arms of each pilot
  pair must finish at synchronized completion (`startedAt` plus positive,
  finite `e2eMs`) strictly before the verified freeze and the first
  confirmation run. Pilot arms in a pair cannot overlap. Even surplus
  screen runs must finish before confirmation starts. Declared counts
  alone never satisfy the screen.
- Confirmation: held-out prompts in **two fresh sessions** (distinct ids,
  `fresh: true`; else `confirmation-sessions-invalid`).
- Sample size preregistered from pilot variability
  (`preregistration{artifactRef, sha256, frozenAt, plannedPairsPerSession}`,
  frozen before the first confirmation run; `preregistration-missing`,
  `preregistration-after-confirmation`). The floor is
  **validator-enforced**: `plannedPairsPerSession` below 5 is
  `preregistration-invalid`, and analysis groups below 5 pairs can
  never pass (`insufficient-pairs`). `preregisterSampleSize` in
  `tools/measure/analysis.mjs` sizes it (normal-approx half-width on paired
  reduction percentages, floor 5 pairs/session). The frozen number governs.
  Each declared session needs exactly `plannedPairsPerSession` for
  **every canonical workload**. Missing workloads and sessions count as
  zero (`confirmation-underfilled`); excess pairs raise
  `confirmation-overfilled`. A confirmation run outside the declared
  sessions raises `confirmation-session-undeclared` and prevents a
  benefit decision.
  Store the frozen plan as a UTF-8 JSON object (subject to the configurable
  16 MiB default artifact budget in §12) with
  `frozenAt`, `plannedPairsPerSession`, `seed` (integer from 1 through
  2³²−1), `sessionIds` (the two fresh session IDs), `comparison`, and
  `schedule`. `comparison` copies the report's `model`, `placement`,
  `git`, `browser`, and `design.confirmation.arms` (as `arms`). Give each
  arm a distinct `id` and record its actual runtime settings; `control`
  names its single `engine`. Each scheduled pair names `sessionId`,
  `workloadId`, `pairId`, `promptId`, `splitSourceRecordId`, and
  `controlSourceRecordId`. Allocate pair and source IDs before collection,
  use a declared workload prompt, and list pairs in execution order within
  each session and workload. Run each pair consecutively, including
  across workloads and sessions on the same host. List the plan's path,
  SHA-256 and byte length in `provenance.rawRefs`; use the same path and
  hash in the report's preregistration. The CLI parses the bytes it
  hashes. The report's timestamp, pair count, `design.seed`, and session
  ID set must match the verified plan (`preregistration-invalid`).
  The verified `frozenAt` must be **strictly before** the first confirmation
  run's `startedAt`; equality is `preregistration-after-confirmation`.
- Order: balanced randomised **AB/BA** per pair, using the verified
  preregistration seed and pair count (`order-seed-missing` if the report
  lacks a valid seed). `expectedOrderSequence` in `tools/measure/analysis.mjs`
  shuffles `ceil(n/2)` AB and `floor(n/2)` BA with Fisher–Yates.
  In each complete session × workload, chronological pair order (start of
  the first arm, without ties) must match the sequence, else
  `order-unbalanced`. Convention: **AB means the split arm ran first**
  (earlier `startedAt`). Analysis and validation both reject arm starts
  that are missing, unparseable, equal, or out of order (`invalid-run`).
  For confirmation, the validator also requires each arm to finish
  before the next begins, with equality allowed at the boundary.
  `startedAt` marks the start of the synchronized `e2eMs` interval on
  the host's common timebase. A start less than the prior arm's duration
  after that arm's start is invalid, both within and between pairs.
  Prefix reuse disabled on confirmation runs
  (`prefix-reuse-not-disabled`); thermal state recorded per run
  (`thermal-not-recorded`); power state, threads, prompt ids and output
  counts held constant within a comparison.

Run records (one per arm execution): `{runId, pairId, sessionId, partition:
warmup|pilot|confirmation|cold-prep, arm: split|control, family, promptId,
workloadId, rawRef, sourceRecordId, orderPattern, phaseKind: warm|cold,
synchronized, e2eMs, ttftMs, promptTokPerS, decodeTokPerS, p95ItlMs,
startedAt, instability, memoryPressure, thermalState, prefixReuseDisabled}`.
For each run, `rawRef` names a UTF-8 JSON Lines file by SHA-256. Write one
collector record per line, with a unique `sourceRecordId`. Copy the record's
fields into the report row and add the report-local `runId` and `rawRef`.
The validator hashes the same bytes it parses. It requires the row's source
ID to resolve to exactly one record in that file, and all listed collector
fields (including timestamps and timings) to match. Missing or mismatched
evidence raises `evidence-ref-missing`. Warmup, pilot, and confirmation
rows use `recordType: timing-run`, `hostClass`, and `hostId`. Only
same-host warmup and pilot records count toward the target screen.
For each warmup, pilot, and confirmation arm, collect `promptTokens`
(tokens actually submitted to the model), `genSteps` (steps actually
completed), and `capacityTokens` (actual configured KV capacity in
token slots). Copy these values from the collector record, not the
workload label or requested sizes. The validator requires all three
in both the raw record and the report row and matches them to the
canonical workload (§7). A missing or noncanonical row dimension
raises `workload-size-mismatch`; a raw/row disagreement raises
`evidence-ref-missing`. Cold-prep rows do not require these dimensions.
Confirmation rows also carry `preregistrationSha256` (hash of the
frozen plan file) and `configurationSha256`. Compute the latter
from the **observed** settings using `configurationSha256()` in
`tools/measure/evidence.mjs`: hash UTF-8 JSON with recursively sorted
object keys of `{model, git, browser, arm, settings}` and add `placement`
for the split arm. `settings` is the corresponding frozen arm object.
The report copies those values; the validator matches them to the
verified record and plan. Extra or duplicate confirmation records for
the same plan in a referenced timing file cannot be omitted. This
does not prove that unsubmitted files do not exist.

Timing rules:

- Every timed run ends at a **synchronized completion** (awaited run,
  readback, or fence) with `synchronized: true`; submit-only times are
  refused (`timing-not-synchronized`, analysis throws `invalid-run`).
- Phase breakdowns are recorded separately: cold preparation (load,
  compile, KV init) vs warm prefill / decode / sampling; bridge sub-phases
  (queued submission, synchronization, readback, conversion, upload, final
  completion) share one common completion point. Shifted queue waits are
  not saved compute.
- Cold and warm records never pool into one aggregate
  (`pair-phase-invalid`); cold-prep is its own partition and is excluded
  from paired analysis.
- Each pair is exactly one `split` + one `control` arm
  (`duplicate-run`, `unpaired-run`). Pilot arms must match on workload,
  prompt and session to count toward the minimum. Confirmation arms also
  match on family, phase and synchronization. The first arm's start time
  determines each confirmation pair's position in the seeded AB/BA order.

Families never pool. GGUF and ONNX runs in one causal comparison raise
`cross-family-pooling` (validator) / throw (analysis). Cross-family numbers
may be tabled descriptively, labelled non-causal; the split-vs-control
comparison is always within one family, one precision, one model, and one
context, against the frozen unsplit counterpart. To describe that control
as the fastest correct option or app path, retain the pilot comparison
against those candidates; the validator certifies only the frozen arms.

## 8. Analysis and the practical-benefit rule

Primary estimand (predeclared, matching the brief's rule): per session and
workload, `reduction% = (1 − median(split e2eMs) / median(control e2eMs)) × 100`
— the ratio of the two arm medians. The median of per-pair ratios
(`pairedRatioReductionPct`) may also be reported, labelled as the distinct
secondary statistic it is; it never substitutes for the primary estimand
in the decision rule. The p95 inter-token-latency change is the median of
per-pair `(split−control)/control × 100`. The independent unit is the
**pair** (run-level), never the token, step or row. Uncertainty:
percentile bootstrap (95%, 2,000 resamples — approved exploratory
precision) resampling whole pairs with the recorded seed, all statistics
from the same resamples. Analysis visits sessions and workloads in lexical
ID order and pairs in first-arm start order (pair ID breaks ties for
standalone analysis), so reordering report rows does not change the
result. Duplicating evidence does not add evidence:
a duplicated `runId`, a duplicated `sourceRecordId`, or an exact
duplicate sample tuple (same session/workload/prompt/arm with
identical `e2eMs`/`p95ItlMs`/`startedAt`, under fresh ids) throws
`duplicate-run` in analysis and records `duplicate-run` in the
validator. Legitimate repeated prompts with distinct measurements or
times are distinct samples and never collide.

Session × workload verdicts compare bootstrap interval endpoints against the
thresholds using exact arithmetic on the parsed timings' canonical decimal
representations, including even-sample medians. Output rounds statistics
and interval bounds to six decimals for display:

- `pass` — reduction CI lower bound ≥ 10% **and** p95-regression CI upper
  bound ≤ +5%, no instability, no memory pressure in any paired run.
- `fail` — reduction CI upper bound < 10%, or p95 CI lower bound > +5%, or
  instability/memory pressure present.
- `inconclusive` — otherwise: the interval crosses a threshold. This is a
  reportable outcome, not a retry trigger.

A 5-pair pilot is a screen and can never confirm benefit. Confirmation
uses exactly the preregistered sessions, schedule, and settings (§7).
An invalid confirmation, including a cohort rejected by the analyzer,
blocks every PASS and cannot establish a benefit FAIL. A threshold-crossing
interval is inconclusive, not an invitation to collect more pairs.

Combined analysis reads `pass` only if **both** confirmation sessions
pass for **every** canonical workload; `fail` if any group fails; otherwise
`inconclusive`. The validator additionally enforces the frozen cohort
and all evidence prerequisites. This is the brief's rule:
≥10% median end-to-end reduction in both sessions on the named workload,
≤5% worse p95 token latency, no instability, no memory pressure. Setup
costs (model reload, cache conversion) are included in end-to-end when the
comparison involves a reload, and reported as their own line when not.

Statistics hygiene (checking-statistical-rigor): no p-values are reported
for these paired medians; the decision rule is the predeclared intervals
against the practical thresholds. (Scale note, not a claim: a one-sided
sign test at n=5 pairs can reach p=0.03125 and a two-sided sign test at
n=6 can reach p=0.03125, so small-n significance is not impossible in
general — it is simply not this contract's rule.) The claim card —
estimand, independent unit, pair counts, seed, multiplicity (3 workloads ×
6 verdicts, benefit judged per named workload, never shopped across
workloads) — travels with every number. Selection (candidate cut, best
unsplit control) is frozen from pilot data; confirmation evaluates the
frozen selection once. Non-significance is never reported as equivalence.

## 9. Memory budget

`memory.shape{layers, kvHeads, headDim, kvDtypeBytes}`, `memory.slots`, and
`memory.budget{weightsLiveBytes, stagingPeakBytes, kvBytes, scratchBytes,
jsHeapBytes, wasmAddressSpaceBytes, wasmMode, driverBytes,
osHeadroomBytes}` plus `memory.unknowns[{field, reason}]` and
`memory.observed{peakRssBytes, steadyRssBytes, source}`.

- KV is recomputed, never trusted: `kvBytes = layers × 2 × kvHeads ×
  headDim × slots × kvDtypeBytes`. For the 0.9B ONNX shape
  (28 × 2 × 8 × 64 × 2 B/token): 56 MiB at 1,024 slots, **224 MiB at 4,096
  slots** (234,881,024 bytes) before transient copies. Slots, all four
  shape fields, and the computed byte count must be positive safe
  integers. Invalid inputs, overflow, or a different reported byte count
  raise `memory-kv-mismatch`. Recalculate per model.
- Every budget line — `weightsLiveBytes` and `stagingPeakBytes`
  included — is either a finite number ≥ 0 or `null` **with** an
  unknowns entry giving the reason (`memory-unknown-unexplained`
  otherwise; a negative or non-finite numeric line is
  `memory-budget-invalid`). Unknowns are
  reported as unknown — staging copies, driver allocations and OS headroom
  are typically unobservable from the page; disk cache and physical RAM are
  separate lines, shared graphics memory is never double-counted, and
  32 GB is never treated as one allocatable browser buffer.
- **WASM32 addressability.** One WASM32 address space is 4 GiB. The 7B Q4
  GGUF alone is 5,592,217,984 bytes (5.21 GiB) and cannot fit in one
  address space. For Wasm32 or GGUF, the validator adds live weights
  (or model size if live weights are unknown) and valid KV bytes. A sum
  above 4 GiB raises `wasm32-addressability`. Invalid KV cannot reduce
  the live-weight lower bound. Loader addressability, WASM mode and buffer
  limits must be proven before scaling beyond 0.9B; test 3.7B, then 7B.
  Chunked loading and staging release are budgeted at peak, not steady.
- Peak and steady resident memory are reported where observable (JS heap is
  labelled as JS heap, never as RSS); anything unobservable stays `null`
  with a reason. Stop on pressure before another OOM; no blind OOM retries.

## 10. Overlap, capacity and offline evidence blocks

Every evidence boolean in this section needs verified raw refs: each
block carries `rawRefs` (SHA-256 values in `provenance.rawRefs` whose
files check out by sha256 + bytes). The `validate-report` CLI verifies
every provenance file relative to the report; library validation without
a verifier resolves nothing and computes no PASS. Self-certified
booleans without verified refs raise `evidence-ref-missing`. The first
`rawRefs` digest names the JSON collector object that establishes the
outcome; other refs are supplemental. Missing or contradictory contents
raise `evidence-record-invalid` and block every PASS. The CLI buffers at
16 MiB per JSON artifact by default (configurable in §12) and streams
timing and attribution logs.

Attribution requires verified raw records for both evidence classes on
each attributed engine, tied to one correlation ID (§4). **No PASS computes while
`issues.length > 0`**: prerequisites are the whole structural/evidence
issue set (confirmation underfill included, computed before any verdict),
and after claim handling any remaining issue demotes every computed PASS
to INCONCLUSIVE — explicit FAIL, BLOCKED and UNKNOWN verdicts are
preserved. An unresolved `fusedBlockRef` is `evidence-ref-missing`.
Substantive kinds are an allowlist
(`matmul`, `gemm`, `attention`, `projection`, `head-projection`, `conv`,
`linear`, `ffn`, `mlp`, `embedding`); `io`/`sync`/`transfer`/`tokenize`/
`sampling`/`dispatch` can never be substantive.

- `overlapEvidence{parallelProjectionsExecuted, joinsMeasured,
  commonCompletion, fusedBlockRef, rawRefs}` — all three flags true, a
  verified `fusedBlockRef`, plus verified raw refs. The
  `parallel-projections` record carries two `projections` (distinct
  `engine` values, `startMs`, `endMs`, `joinMs` on a common clock) and
  `completedMs`. The intervals must overlap, and both joins must finish
  by completion. `fusedBlockRef` names a `fused-block` record with
  matching `comparisonId` and `completionPoint`, `synchronized: true`,
  and positive `elapsedMs`. Sequential cuts
  alone compute `overlap: UNKNOWN` on target and can never pass it.
  No KV movement across runtimes at the prefill/decode boundary without
  cache-equivalence and break-even proof recorded first.
- `capacityEvidence{modelId, contextTokens, completedOnSplit,
  bestSingleCompleted, matchedPrecisionModelContext, workloadRef,
  achievedSpeedTokensPerSec, rawRefs}` —
  `capacity: PASS` needs split completed, best single-device config (same
  precision/model/context) did not, a finite positive
  `achievedSpeedTokensPerSec`, and a verified `capacity-comparison`
  record. Its `split` and `bestSingle` match on `modelId`, `modelSha256`,
  `modelBytes`, `contextTokens`, `workloadRef`, and `precision`. Both arms
  use the frozen precision. The model or context must be larger than the
  report's baseline. A model with
  the baseline SHA-256 must have the baseline byte count. Each arm
  records its effective `configuration`, including every setting in
  its frozen arm object and `modelSettings` (the frozen model's settings
  apart from model/tokenizer identity, format, precision, and context).
  The values must match exactly: added, missing, or changed settings
  invalidate the evidence even if the digest is valid. The split adds
  the frozen `placement` and uses its frozen `engines` list; the control
  uses `engines: [engine]` for its frozen `engine`. Both frozen arms
  must specify a runtime.
  Its `configurationSha256` hashes `{modelId, modelSha256, modelBytes,
  contextTokens, workloadRef, precision, configuration}` using the canonical
  JSON recipe in §7. The engine list contains distinct physical engine IDs
  (`cpu`, `igpu`, `npu`). The `completed` split arm requires at least two
  engines and an `observedSubstantiveEngines` list matching that set, from
  substantive model work in this capacity run. The `capacity-limited`
  single arm need not reach model execution.
  This comparison establishes capacity against the frozen control, not
  against untested single-engine settings.
  `split.tokensPerSec` matches the reported speed. Capacity and benefit
  remain separate verdicts.
- `offlineEvidence{provisioned, browserClosed, disconnected,
  relaunchedViaEntry, promptAnswered, followUpSameConversation, stopped,
  freshConversation, networkDisabled, localModelUsed, rawRefs}` — every
  field true required on target, with the raw refs naming the recorded
  sequence and every post-disconnect request classified:
  Cache Storage/OPFS and same-origin service-worker fetches are valid
  offline; any *required* external fetch fails it and names the request.
  The `offline-sequence` object records `events` in this order:
  `provisioned`, `browserClosed`, `disconnected`, `networkDisabled`,
  `relaunchedViaEntry`, `localModelUsed`, `promptAnswered`,
  `followUpSameConversation`, `stopped`, `freshConversation`. Each
  `postDisconnectRequests` entry records `url`, `required` (boolean),
  and `source` (`cache-storage`, `opfs`, `same-origin-service-worker`,
  or `external`). An open tab is insufficient.

## 11. Issue codes

Validator (`tools/measure/validate-report.mjs`, exit 0 = valid,
2 = any issue, including usage/parse failures) emits:

`schema-mismatch`, `provenance-raw-missing`, `git-sha-missing`,
`browser-info-missing`, `model-hash-missing`, `tokenizer-hash-missing`,
`precision-missing`, `cache-identity-missing`, `substantive-misclaim`,
`substantive-attribution-unknown`, `attribution-uncorrelated`,
`attribution-evidence-incomplete`, `attribution-record-invalid`, `no-second-engine-substantive-op`,
`control-missing`, `control-not-executed`,
`negative-control-undetected`, `canary-missing`, `canary-undetected`,
`correctness-check-missing`, `correctness-fixture-prompts`,
`tolerance-freeze-missing`, `tolerance-freeze-after-device`,
`tolerance-input-overlap`, `tolerance-ungrounded`,
`reference-not-independent`, `workload-size-mismatch`,
`workload-mismatch`, `pilot-warmups-insufficient`,
`pilot-pairs-insufficient`, `order-seed-missing`,
`preregistration-missing`, `preregistration-after-confirmation`,
`preregistration-invalid`,
`confirmation-sessions-invalid`, `confirmation-session-undeclared`,
`confirmation-underfilled`, `confirmation-overfilled`, `duplicate-run`,
`run-family-mismatch-model`, `timing-not-synchronized`,
`pair-phase-invalid`, `run-instability`, `memory-pressure-run`,
`thermal-not-recorded`, `prefix-reuse-not-disabled`,
`pair-incomplete`, `partition-mixing`, `order-unbalanced`,
`cross-family-pooling`, `family-mismatch`, `memory-kv-mismatch`,
`memory-unknown-unexplained`, `memory-budget-invalid`,
`wasm32-addressability`,
`evidence-ref-missing`, `evidence-record-invalid`, `invalid-run`, `pass-claim-on-simulated`,
`pass-claim-off-target`, `pass-claim-unsupported`.

Analysis (`tools/measure/analyze-pairs.mjs`) throws coded errors for
`cross-family-pooling`, `duplicate-run`, `unpaired-run`,
`pair-incomplete`, `invalid-run`, `invalid-pilot` instead of guessing.
Its output carries `complete` and `workloadsPresent`: combined can
read `pass` only when every canonical workload is present and every
session×workload group holds at least five pairs; partial coverage
caps combined at `inconclusive` while per-group statistics are
preserved. Only the validator computes contract `benefit`.
`invalid-run` also covers zero/non-finite control or split baselines
(zero control p95 included) and arm-timestamp chronology disagreements
with `orderPattern`.

## 12. Tools in this change

| Path | Role |
|---|---|
| `tools/measure/contract.mjs` | schema constants, exact workloads, thresholds, KV/WASM32 arithmetic, report validator |
| `tools/measure/analysis.mjs` | paired median + pair-bootstrap analysis, practical-rule verdicts, preregistration sizing, seeded AB/BA sequence helper |
| `tools/measure/fixtures.mjs` | deterministic seeded prompt fixtures + manifest verification |
| `tools/measure/evidence.mjs` | Collector outcome predicates and canonical configuration digest |
| `tools/measure/validate-report.mjs` | CLI: streams provenance files to hash and index NDJSON records, with bounded buffering for JSON artifacts |
| `tools/measure/analyze-pairs.mjs` | CLI: runs JSON → analysis JSON |
| `tools/measure/make-fixtures.mjs` | CLI: print the manifest, or write it to a supplied path |
| `test/measure-contract.test.mjs`, `test/measure-analysis.test.mjs`, `test/measure-fixtures.test.mjs` | assertion-red-first behaviour tests (stdlib only, no installs) |

The CLI streams one provenance file at a time. Its default buffer budget
for each referenced JSON artifact is 16 MiB; set the local
`TABRUN_MEASURE_ARTIFACT_BYTES` environment variable to a positive integer
to raise it for a larger plan. The same setting limits an individual
NDJSON line in characters, not the size of the whole stream. Over-budget
evidence cannot support a PASS; the budget does not change plan sizing.

Run focused: `node --test --test-force-exit test/measure-*.test.mjs`.
These are seconds-long; heavy/target runs remain the director's lease.

## 13. Director approval record and remaining open items

Approved as `tabrun-measure/v1` with the seven mandatory corrections
applied in this text (TOPS arithmetic, p-value wording, primary estimand,
pilot/underfilled confirmation caps, corroborated attribution, resolvable
evidence refs, mechanics-only fixtures). Six verdicts stand. Remaining
open items, none of which block mechanics work:

1. Logits/full-block/KV-suffix tolerance grounding: held-out
   independent-reference assets do not exist yet, so those tap families
   stay `tolerance-ungrounded` with no invented signoff. A separate
   freeze, grounded in held-out reference runs, is required before they
   can pass.
2. `placement.cacheIdentityFields` exact names: placement supplies them
   when its cache-identity mechanics land; the contract requires the
   field list, not its contents.
3. Real tokenizer high-margin acceptance prompts: BLOCKED pending the
   real tokenizer plus the held-out reference freeze (§6).
