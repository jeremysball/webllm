# Phase A guided device probe — 265U runbook

Standalone, offline, opt-in. Collects **separate single-engine runs only**:
no cross-engine computation, no model download, no admin/native install.
This answers one question per requested engine: does this browser dispatch a
substantive FP16 projection, what does it *report* it ran on, and can that be
correlated with an external device trace? Trace **attachment alone never
attributes**: devices + attached trace + substantive pass + detected negative
control → `COLLECTED` (honest collected-evidence status). The Phase A
classifier **never emits `ATTRIBUTED` or `CONTROL`**: there is no validator
here, and JSON-supplied candidate fields (`correlationEvidence`,
`disabledValidation`, including fabricated `validated: true` payloads) are
preserved raw as untrusted evidence only — a boolean toggle promotes
nothing. Binding runId/engine/op/trace-sha256 is a later independent gate.
`graph.devices` alone → `UNKNOWN`. There is no hybrid claim in Phase A, ever.

## Stage (once, transient scratch only)

You need: the repo checkout (for esbuild + playwright-core in
`node_modules`), Chrome, and ~10 MB free. No network is used by the probe
itself (the runner blocks non-loopback always, and everything after it
calls the page `lock()` binding once the bundled script has loaded).
The final reproducible bundle and runner copy are preserved beside the
brief at `evidence/device/bundle/` (`checked.js` + `device-runner.mjs`,
no dependency/model copies); scratch staging below is transient.

```bash
mkdir -p /tmp/device-probe-stage && cd /tmp/device-probe-stage
<repo>/node_modules/.bin/esbuild <repo>/tools/device-probe/probe.mjs \
  --bundle --format=esm --outfile=checked.js
# (the runner is invoked by its repo path so its playwright-core import
# resolves from the repo's node_modules; it reads checked.js from cwd)
```

Windows (PowerShell): same commands with `\node_modules\.bin\esbuild.cmd`,
and set `$env:CHROMEPATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'`
(the runner defaults to that path when `/usr/bin/chromium` is absent).

## Trace capture (same run, automatic)

There is no trace input and nothing to record by hand. The runner captures
a Chrome trace from the **same** headless session that runs the probe, over
CDP: `Tracing.start` before the compute, run markers
(`console.timeStamp` + `performance.mark`/`measure`,
`device-probe-phaseA:start`/`:end`) bracketing the compute, `Tracing.end`
after, events streamed to the trace **output** file you name. After
capture the runner hashes the finished file (sha256 + bytes + marker
found inside the trace) and calls `window.attachDeviceTrace(...)`, which
reclassifies the already-collected runs in-page. Attachment requires the
marker to be present in the trace, so the trace provably belongs to this
run; even then the best verdict is `COLLECTED` — the trace itself may lack
physical-device proof, and correlation is never self-validated here.

Hand the trace output file back with the JSON. If you omit the trace
argument, expect every run to classify `UNKNOWN`; that is the correct,
honest result for `graph.devices`-only evidence, not a failure of the run.

## Run

```bash
cd /tmp/device-probe-stage
CHROMEPATH=/path/to/chrome node <repo>/tools/device-probe/runner.mjs device-phaseA.json trace-output.json
# without CDP trace capture the second argument is simply omitted:
# node <repo>/tools/device-probe/runner.mjs device-phaseA.json
```

The second argument is where the trace is **written** (created by this
run; it need not exist beforehand). Navigation and the script-loaded
wait are bounded (30 s); the probe compute `evaluate` is not bounded by
Playwright's default timeout and there is no watchdog — if the
device/browser hangs, cancel manually (Ctrl-C / kill the process).

On the actual 265U only, also set `DEVICE_HOST_CLASS=target-265u` (never
set it elsewhere; default is `unknown`).

Output: `device-phaseA.json`, documented under [Phase A report schema](#phase-a-report-schema).
The console shows one
`TEST DEVICE_RUN {...}` line per engine request (`npu`, `gpu`, `cpu`,
default, plus the labelled `disabled-engine-control` cpu run) and a final
`RESULT` line with the verdict counts.

What is recorded per run: `runId`, the raw requested options object vs
observed devices (browser-reported `graph.devices` + dispatch wrapper,
dispatch calls/form and errors all preserved verbatim in the final JSON,
kept separate),
`opSupportLimits()` verbatim (sanitized), substantive FP16 projection
result vs float64 reference (`atol 0.004 / rtol 0.01`, the frozen
V-projection tolerance), corrupted-input negative-control outcome,
dispatch call counts/forms, and the classification with reasons.

## Phase A report schema

`schema` is `device-probe-phaseA/v0-provisional` and `phase` is `A` for this
single-engine capability collection. `hybridClaim` and `crossEngine`
are always `false`.

- `measureContract.ref` points to this section. `pendingMeasureContract`
  is `true`: `measureContract.schema` and `mapping` name the intended
  `tabrun-measure/v1` mapping, not conformance to the separate campaign
  contract. `campaignReport` is `false`; `blocksNotCollected` lists the
  omitted campaign blocks.
- `host` records browser and operator metadata. `provenance` records
  the collector, timestamp, and raw trace references. `externalTrace`
  records attachment status and, when available, the hash, byte count,
  and marker check.
- `runs` holds the per-run records described above. `requestedEngine`
  describes the request; `observedEngine` maps a single recognized
  browser-reported device (`cpu`, `gpu`, `igpu`, or `npu`), otherwise
  `unknown`. `op` describes the projection. `evidence.kinds` lists the
  evidence sources; `evidence.refId` is the attached trace hash or `null`.
- `controls` records whether the disabled-engine control was `missing`
  or `attempted-unverified` and whether the corrupted input was
  `detected` or `undetected`. `summary` counts runs by classification.

## Send back

`device-phaseA.json` + the trace file + Chrome version + whether the laptop
was on AC power. Nothing else is needed; the JSON contains no paths,
usernames, or model data.

## Reading the result

- `COLLECTED` — substantive pass + observed engine + trace attached +
  negative control detected (a correctly sized, finite output outside
  tolerance). With a passing substantive arm, a malformed control output
  leaves the run `INVALID`. Phase A never emits `ATTRIBUTED`: JSON-supplied
  correlation/validation candidates are preserved raw untrusted, and
  actual independent target validation is a later gate — not a toggle.
- `CONTROL_UNVERIFIED` — disabled-engine and corrupted-control arms:
  labelling a cpu-context run establishes nothing about disabling, and
  fabricated `disabledValidation` booleans promote nothing. Actual
  engine-absence validation paired with a positive run is a later gate.
- `UNKNOWN` — no devices reported, unrecognised/conflicting observed
  devices, or no trace attached.
Dispatch counts are recorded per form (`dispatchCountsByForm`:
`context.dispatch` / `graph.dispatch`) — both entry points are
observed, so a fallback dispatch is never invisible. `host.class` is
preserved verbatim but marked `operator-asserted-no-auto-proof`.
- `INVALID` — corrupted control not detected; the run proves nothing.
- `FAIL` — projection mismatch (including any nonfinite output) under
  the frozen tolerance; record the `maxRatio`/`firstViolation` fields,
  do not widen tolerances.

## Reproduce the unit checks (repo, seconds)

```bash
node --test --test-force-exit test/device-probe.test.mjs
node --check tools/device-probe/probe.mjs
node --check tools/device-probe/runner.mjs
node --check tools/device-probe/core.mjs
```
