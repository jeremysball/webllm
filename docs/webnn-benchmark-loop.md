# Tabrun WebNN benchmark loop

December 13, 2026 · base 92bcfe5 · perf/webnn-benchmark-loop

## Goal and evidence

Find out whether JavaScript round trips for KV state or intermediate activations cause measurable decode latency. Earlier previous Linux runs reported CPU despite requesting NPU. CPU results validate mechanics only. Treat the target laptop NPU as unverified. Aim for one opt-in browser session that tests preinstalled variants and returns machine-readable results while active.

## 1. Establish a reproducible baseline

Inspect public/webnn-benchmark-report.js, runtime diagnostics, adapter, worker, existing tests and prior KV experiments. Check inference-perf branch for overlap without changing it. Record base revision, test failures, available fixtures and exact reproduction commands. Write failing tests before each change. Preserve default inference and diagnostics. Never commit model files.

## 2. Instrument the application

Add opt-in counters around graph compilation, prefill, dispatch, tensor reads/writes and sampling. Separate cold load, warm time to first token and steady decode. Count calls and logical bytes by tensor purpose. Time submission separately from completion through existing awaited output reads. Avoid extra fences inside timed runs. Read wait includes queued compute. API bytes are not physical memory traffic. Correlate optional browser traces using performance marks in separate diagnostic runs. Record requested backend, evidence of observed device, fallback, mixed and unknown. Never infer NPU from request or speed.

## 3. Run controlled experiments

Start with synthetic round trips at several sizes using equal work and matched completion points. Compare current JS path with retained WebNN tensors using compatible shapes and ping-pong buffers. Test KV and activation changes independently when supported. Surface unsupported paths explicitly. Keep model hash, quantization, token IDs, graph work, context length and sampling fixed. Use locally available K2 0.9B INT4 if compatible. First verify exact greedy IDs and numerical output within a preregistered tolerance, then replay fixed tokens for timing. Warm up both paths twice and run at least five paired repetitions alternating order. Report raw paired deltas, median, p95 token latency, tokens/s, logical bytes/token, errors and sample counts. Exclude invalid or interrupted runs with reasons. No speed claims for unmatched devices or incorrect output.

## 4. Close the loop locally

Implement a small local queue and results collector outside the production app with a documented versioned JSON contract. Default to disabled, loopback-only development. Opt-in browser runner polls while active, accepts only bounded allowlisted preset IDs and parameters for bundled code and synthetic data. No remote scripts, shell, URLs or arbitrary model downloads. Require authenticated scoped pairing and explicit origin checks. Enforce expiry, lease, idempotent results, bounded retries with backoff and duplicate suppression. Stop and disconnect controls, visible status, pause on hidden tab, recover after reload with consent. No guarantees during sleep. Test offline export/import as fallback.

Transport structured metrics and fixed diagnostic codes only. Reject unknown fields, oversized data, raw logs, tokens, prompts, user agent strings, file paths, credentials and device identifiers. Keep secrets outside logs. Test malformed jobs, replay, auth failures, disconnects, timeouts, duplicate delivery and cancellation. Demonstrate enqueue → browser execution → result → next preset locally. Do not contact employer hardware, deploy, expose endpoints, or transmit telemetry externally. Document what permission and HTTPS setup would be needed for a future laptop run.

## 5. Delivery

Run targeted tests and available browser smoke tests, then repo checks. Prove normal mode makes no collector requests. Keep real, simulated and pending evidence separate. Leave atomic conventional commits on the isolated branch, a reproducible runbook, sanitized sample report and remaining limitations. Hardware acceptance requires verified NPU execution and repeated correct paired runs. No merge or production changes.
