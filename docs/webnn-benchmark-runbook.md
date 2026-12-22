# WebNN benchmark loop runbook

Reproducible local loop for the Tabrun WebNN benchmark work. The collector
is disabled by default, loopback-only, and lives outside the production app
in `tools/benchmark-loop/`. The plan this implements is
`docs/webnn-benchmark-loop.md`.

## What exists

- Instrumentation (`public/webnn-instrumentation.js`): opt-in counters for
  compile, prefill, decode and sampling phases; dispatch/read/write calls
  and logical bytes by tensor purpose (`kv`, `activation`, `logits`,
  `input`, `other`); submission time split from awaited completion; cold
  load, warm time-to-first-token and steady decode kept separate; requested
  backend recorded separately from observed device evidence (`npu`, `cpu`,
  `gpu`, `mixed`, `unknown`, plus a `fallback` flag). NPU is never inferred
  from the request or from speed. Disabled counters record nothing.
- The existing benchmark (`public/onnx.js`) supplies enabled counters only
  for benchmark runs; normal inference uses a shared disabled instance.
  The report (`public/webnn-benchmark-report.js`) carries a sanitized
  `instrumentation` block with numbers and fixed codes only.
- Synthetic round trips (`public/webnn-roundtrip-experiment.js`): host path
  (write + dispatch + read each step) versus retained WebNN tensors with
  ping-pong buffers (one final read), equal graph work and matched
  completion points (both end at an awaited `readTensor`). Sizes are the
  allowlist `[16, 64, 256, 1024]` matrices. Output must match within the
  preregistered tolerance (atol 0.05, rtol 0.01, exact top-id) before any
  timing counts; drift invalidates the size. Both paths warm up twice,
  then run at least five paired repetitions alternating order. Reports raw
  paired deltas, median and p95 per path, logical bytes per run, errors and
  sample counts. Unsupported paths are reported as `unsupported`, never
  timed. This complements the existing model KV A/B in
  `public/components/webnn-kv-probe.ts`, which remains the path for real
  model KV host-versus-resident comparisons.
- Local loop (`tools/benchmark-loop/`): versioned contract
  (`webllm-benchmark-loop-v1`), in-memory queue with scoped pairing auth,
  origin allowlist, job expiry, leases, idempotent results, bounded
  retries with backoff and duplicate suppression; loopback HTTP collector;
  browser runner (`public/benchmark-loop-client.js`) that polls only while
  explicitly connected, pauses on hidden tabs, stops on request, and
  resubmits a pending result after reload only with stored consent.
  Presets are allowlisted (`ping`, `synthetic-roundtrip`,
  `fixed-benchmark`) with bounded parameters; there are no remote scripts,
  URLs, shell commands or model downloads. Offline export/import JSON is
  the fallback transport.

## Contract summary

Jobs: `{schema, presetId, params}` only. Results:
`{schema, resultId, jobId, presetId, status, startedAt, finishedAt,
metrics, errorCode?, attempt?}` with `status` in
`complete|failed|unsupported` and `errorCode` from the fixed set in
`tools/benchmark-loop/contract.mjs`. Unknown fields, oversized payloads
(jobs over 8 KiB, results over 64 KiB), string metrics, and any
prompt/token/path/user-agent/credential/device-identifier material are
rejected. Metrics are finite numbers, booleans, null, number arrays or
nested objects of the same, depth and key-count bounded.

## Run the loop locally

1. Generate a pairing token out of band and start the collector:

   ```sh
   export WEBLLM_BENCH_TOKEN="$(node --input-type=module -e "import {generatePairingToken} from './tools/benchmark-loop/server.mjs'; console.log(generatePairingToken())")"
   node tools/benchmark-loop/collector.mjs --port 8797 --origin http://127.0.0.1:18774
   ```

   The token is read from the environment only and never logged. Keep the
   collector running; Ctrl-C stops it. State is in memory; use
   `GET /export` (Bearer) to save it.

2. Enqueue a preset:

   ```sh
   curl -s -X POST http://127.0.0.1:8797/jobs \
     -H "Authorization: Bearer $WEBLLM_BENCH_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{"schema":"webllm-benchmark-loop-v1","presetId":"ping","params":{}}'
   ```

3. Serve the app (`npm run build && npm start`, port 18774 by default),
   open Settings → Device diagnostics → "Local benchmark loop (opt-in)",
   enter the collector URL and the same pairing token, and choose
   **Connect and start**. The runner polls while active, shows status,
   pauses while the tab is hidden, and **Stop and disconnect** ends
   polling. Results return to the collector; the next queued preset is
   leased after each result.

4. Collect results:

   ```sh
   curl -s http://127.0.0.1:8797/export -H "Authorization: Bearer $WEBLLM_BENCH_TOKEN"
   ```

No guarantees are made while the machine sleeps: leases and job expiry are
wall-clock based, and an expired lease returns its job to pending.

Offline fallback: save the export JSON from step 4 (or from an
unreachable-network page via Download JSON in the existing benchmark
section), then `POST /import` it, or import it into a fresh collector,
always with the pairing token. Import re-validates every result.

Mechanics demo without a browser (simulated paths, no device claim):

```sh
node tools/benchmark-loop/demo.mjs
```

This enqueues `ping` then `synthetic-roundtrip`, executes both through the
runner over real loopback HTTP, and prints the collected results.

## Tests

```sh
node --test --test-force-exit test/webnn-instrumentation.test.mjs \
  test/webnn-roundtrip.test.mjs test/benchmark-loop.test.mjs \
  test/webnn-timing.test.mjs test/webnn-dispatch.test.mjs \
  test/webnn-diagnostics.test.mjs test/webnn-kv-probe.test.mjs
npm run check        # typecheck, lint, analyze, full unit suite
npm run build
node --test --test-force-exit test/webnn-benchmark-ui.test.mjs   # browser smoke
```

Normal mode makes no collector requests: the runner client is a lazy chunk
imported only by the Connect action, a disabled runner performs zero
fetches (tested), and the browser smoke test's network assertions pass.

## Evidence classes

Keep these separate in every report:

- **Real**: measured on a verified device with observed device evidence
  (for example `observedDevice: "npu"` from graph devices on every
  dispatch) and correct output. Hardware acceptance requires this plus
  repeated correct paired runs.
- **Simulated**: in-memory stand-ins (the demo, unit-test fakes). Proves
  mechanics only.
- **Pending**: requires hardware this environment does not have — a real
  WebNN device run of the synthetic preset and of the model KV probe, and
  any NPU claim for the target laptop (unverified; earlier runs reported
  CPU despite requesting NPU).

`docs/webnn-benchmark-sample-report.json` is a sanitized simulated sample.

## Future laptop run: permissions and HTTPS needed

- A secure context is required for WebNN (`navigator.ml`): HTTPS origin,
  or `http://localhost`/`http://127.0.0.1` as potentially trustworthy.
- The app page (HTTPS in production) calling an `http://127.0.0.1`
  collector may hit mixed-content blocking. A future run should terminate
  HTTPS at the collector with a locally trusted certificate (for example
  mkcert with its CA installed in the OS/browser trust store) and pass an
  `https://` loopback base URL; the runner accepts only loopback hosts
  (127.0.0.1, localhost, ::1) over either scheme and refuses every
  non-loopback base URL, so the pairing token cannot be sent off-machine.
  Verify the exact mixed-content behaviour on
  the target browser before relying on it.
- WebNN needs the browser's WebNN feature enabled for the origin
  (Chrome/Edge settings or flags such as `WebNNFromJS`, depending on
  build), an NPU driver exposed to the browser, and Float16 support where
  the FP16/INT4 graphs require it. The existing WebNN NPU check in
  Settings reports browser-reported graph devices; treat absence as
  `unknown`, never as NPU.
- Provision the pairing token out of band (password manager or equivalent),
  scope it to this collector only, and rotate it after the run. Do not
  commit it, paste it into issues, or send it to any non-loopback endpoint.
- No employer hardware was contacted for this work; do not point the
  collector at employer machines or expose it beyond loopback without a
  separate security review.

## Limitations

- API (logical) bytes are element counts times type width, not physical
  memory traffic; read wait includes queued compute because completion is
  observed through awaited output reads, and no extra fences are taken
  inside timed runs.
- `submitMs` for `session.run` is the synchronous call span; ORT-internal
  dispatch is not separately observable from JavaScript.
- INT4 phase timing records one sample per input row. Each row runs the
  layer stack, and the final row can also run the output head. The costs
  returned by `turn.run()` cover the full span, including layer and head
  execution counts and elapsed times.
- Performance marks (`webnn-bench:*`) exist for separate diagnostic trace
  runs only and are not taken during timed runs.
- The queue is in-memory; durability is export/import only. Sleep,
  shutdown and browser crashes lose unexported state (a pending result
  survives reload only when recovery consent was granted).
