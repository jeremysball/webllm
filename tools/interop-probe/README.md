# Tabrun interop probe — browser capability & synchronization

Opt-in, standalone probe (nothing runs in the app by default). It answers,
per browser build: can one `MLContext` be shared across chained graphs,
what does a forced host round-trip (`readTensor`/`writeTensor`) cost next
to it, what changes with a second independent context bridged over the
host, and what WebGPU export/import surface exists? Both the raw WebNN
API (`MLGraphBuilder`) and the ORT-Web WebNN execution provider (the
production path) are exercised.

Arms per payload: `shared` (resident tensor between stage 1 and 2),
`host` (forced host read between stages, same context), `independent`
(second context for stage 2, host bridge). Payloads are fixed: 3 KiB
(768 float32) and 96 KiB (24576 float32), deterministic dyadic values.
Every arm ends with the same common final `readTensor` and a bit-exact
comparison against the known payload; a corrupted-input negative control
must be flagged (exactly one differing element). Timing separates
submission (synchronous call return) from completion (awaited
dispatch/run promise where the platform returns one, else the awaited
final read — labelled `completionEvidence`). Protocol: 2 warmups, then
>=5 alternating pairs (order reverses each pair). Raw per-run JSON is
logged as `TEST INTEROP_RUN {...}` lines and returned by
`window.runInterop(params)`.

Placement discipline: requested `deviceType` and browser-reported
placement (`graph.devices`, ORT dispatch wrappers) are recorded
separately. Chrome currently accepts `deviceType:'npu'` on machines
without an NPU and reports e.g. `graph.devices: ['cpu']` — observed
placement is `unknown` unless the browser actually reports devices.
No zero-copy or NPU claim is ever derived from timing.

WebGPU interop is feature-detected, not assumed: adapter/device
creation, `MLContext.createExportableTensor(desc, gpuDevice)`,
`MLTensor.gpuDevice`, `MLContext.exportToGPU`, and
`createContext({device})` are attempted only where the named entry
points exist; absences and errors are recorded in the capability JSON.
Tensor ownership return is probed via `MLTensor.destroy()` on spent
tensors and ORT tensor `dispose()`.

## Graphs (no python-onnx needed)

`build_graphs.mjs` hand-encodes the two Identity graphs (84/88 bytes);
regenerate after any change and re-run the unit test, which loads them
in ORT WASM and checks bit-exactness:

```
node tools/interop-probe/build_graphs.mjs
node --test --test-force-exit test/interop-probe.test.mjs
```

## Run offline (any laptop with Chrome/Chromium)

Stage a scratch dir (repo `node_modules` provides esbuild,
onnxruntime-web and playwright-core):

```
mkdir -p /tmp/interop-stage/graphs
cp tools/interop-probe/runner.mjs /tmp/interop-stage/interop-runner.mjs
cp tools/interop-probe/graphs/*.onnx /tmp/interop-stage/graphs/
cp node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm \
  /tmp/interop-stage/ort.wasm
./node_modules/.bin/esbuild tools/interop-probe/probe.mjs --bundle \
  --format=esm --outfile=/tmp/interop-stage/checked.js
cd /tmp/interop-stage
CHROMEPATH=/usr/bin/chromium node interop-runner.mjs 5 raw,ort 3KiB,96KiB
```

`CHROMEPATH` defaults to the Windows Chrome path used on test laptop
(`C:/Program Files/Google/Chrome/Application/chrome.exe`). The runner
is guarded like the vprobe runner: loopback only, network blocked after
`window.lock()`, 500 ms memory watchdog, 185 s cutoff. It prints
`TEST INTEROP_CAPABILITY`, one `TEST INTEROP_RUN` per run, and a final
`RESULT` line with summaries, placement, and negative controls.

## Findings so far

Local Chromium 158 headless (Linux, no GPU adapter): all arms bit-exact
at both payloads, negative controls detected, `graph.devices` reports
`['cpu']` for every requested deviceType including `'npu'`.

test laptop Windows Chrome 159 (i7-12700H): all arms bit-exact at both
payloads (88 runs), 4/4 negative controls detected, all 20 shared-vs-host
paired deltas negative (timing only — no zero-copy claim). Placement
unknown: `graph.devices` is empty for every request and ORT dispatch
wrappers saw no devices, even though contexts were created for
`deviceType:'npu'/'gpu'/'cpu'` — requested is not observed. WebGPU
interop worked on this build: NVIDIA (ampere) adapter + device,
`createContext({device})` accepted, `createExportableTensor(desc,
gpuDevice)` created a tensor whose `exportToGPU()` returned a
`GPUBuffer`, and `destroy()` returned ownership on spent tensors.
test laptop Linux Chrome-for-Testing 156 (WSL): also all-exact; there
`deviceType:'gpu'` ping reported `graph.devices:['gpu','cpu']` while
`'npu'` reported `['cpu']`, and no WebGPU adapter was present headless.
Raw logs are kept with the dispatch job evidence; re-run the commands
above to reproduce.
