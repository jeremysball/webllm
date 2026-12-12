# Performance baseline

Measured 2026-12-12 on this Linux x64 workstation, headless Chromium
(`/usr/bin/chromium`), real v86 guest from the `omp-read-1` package
fixtures, release build. Numbers are single-machine baselines for
comparing later changes, not user-device guarantees.

## Terminal input and output

Measured with the real guest booted through the normal Terminal tab
(harness: Playwright `keyboard.type` plus `waitForFunction` polling,
so values include harness dispatch and polling overhead):

| Signal | Result |
| --- | --- |
| Keypress to echo, 10 char marker typed at prompt | median 65 ms, samples 54 to 77 ms (n=5) |
| Burst output, 159 KB from a shell loop | 5.4 s end to end, about 29 KiB/s |
| Long tasks during boot, typing and burst | max 419 ms once; several 50 to 186 ms tasks around boot; burst rendering stayed at or under 186 ms per task |

Interpretation:

- Echo latency is dominated by harness and frame scheduling, not by
  the 4 KB microtask drain in `terminal-output.ts`. No change there.
- Burst throughput is guest-bound (ash loop generating lines). The
  browser side kept up: `BURSTDONE` rendered and the prompt returned
  with no error tasks above 186 ms.
- The single 419 ms long task occurred once, in the first boot window,
  and its attribution is unverified. Candidates in the same window:
  one-time `WebAssembly.compile` of the 3.1 MB `v86.wasm` in
  `loadTerminalBootAssets` (`terminalModule`), project snapshot
  capture and gzip, and initrd Blob assembly. V8 compiles WASM on
  background threads, which argues against the compile theory.
  Disambiguate before acting: repeat Start, Stop, Start in one page
  (compile is one-time per document; snapshot and gzip recur), or
  add `performance.mark` around `terminalModule` versus snapshot
  capture. Moving compile into the worker is only worth it if that
  test clears compile, and must keep the compiled-module reuse
  invariant in `test/terminal-pty.test.mjs`.

## Boot-time main-thread work

Long tasks of 50 to 186 ms cluster around Terminal start:
project snapshot capture and cpio assembly in
`guest-terminal-transport.js` run on the main thread before the VM
worker exists. This is a remaining boot cost alongside the
unattributed 419 ms task above. Moving snapshot packing into a worker is a larger
refactor; do it only if boot latency on real devices confirms it.

## Tokenizer

`@huggingface/tokenizers` `Tokenizer.encode` runs on the main
thread in `public/onnx.js` when building a prompt. Node benchmark
with the INT4 tokenizer files:

| Input | Median encode |
| --- | --- |
| Small prompt (about 130 tokens) | 0.5 ms |
| Large prompt (about 2400 tokens) | 7.5 ms |

Linear extrapolation puts an 8k token prompt near 25 ms. Compared
with generation time this is negligible. No worker move planned.

## WebNN

No WebNN device exists in this environment (headless software
Chromium), so host versus resident KV timing could not be measured
here. `test/webnn-kv-probe.test.mjs`, `test/webnn-dispatch.test.mjs`
and `test/webnn-timing.test.mjs` pass (11 tests, logic only). The
device A/B (same graph, same prompt, host KV copies versus resident
KV) still needs a real GPU run; see TODO #11. Expected prefill
allocation failure on some devices (TODO #11) predates this
baseline and is unchanged.

## Chat generation path

Not profiled in this baseline: it needs a prepared model and a
device run, which belongs with the P5 model correctness work
(TTFT, tokens/s, long tasks during streaming). TODO #06 stays open
for that measurement.

## Already off the main thread

- v86 guest emulator: dedicated worker.
- wllama GGUF inference: its own worker.
- INT4 pack and verify: dedicated workers.
- Service worker: shell, runtime and model caching.
