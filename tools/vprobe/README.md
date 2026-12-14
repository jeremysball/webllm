# Layer-0 V-projection probe (serial vs batched)

Isolates the first-divergence stage of the Windows WebNN INT4
serial-vs-batched parity failure: RMSNorm -> V projection ->
reshape/transpose -> KV concat, at rows=1 (32 chained) vs rows=32.
Comparison rules and frozen tolerances were committed before any run
(see `COMPARISON-RULES.md`); exact-bit equality and numerical
acceptance vs an independent float64 reference are reported separately
for every tap (`normed`, `v_pre`, `v_new`, `present_value`).

Arms: `seeded` (preserved 6bb4171 FP16 fixture weights), `fp16deq`
(FP16 MatMul from the dequantized real layer-0 V weights), `int4`
(real production MatMulNBits, packed codes/scales verified against
`layout.json` SHA-256), `int4corrupt` (deliberately corrupted control;
must fail). Variants: `raw` (no norm), `norm` (production RMSNorm ops).

Build graphs (needs a python with `onnx`, e.g. a venv):

```
python3 tools/vprobe/build_graphs.py --out /tmp/vprobe-graphs
```

Linux WASM control (Node, same graph hashes):

```
node tools/vprobe/probe-node.mjs --graphs /tmp/vprobe-graphs \
  --repeat 2 --out results.json
node --test --test-force-exit test/vprobe-reference.test.mjs \
  test/vprobe-matrix.test.mjs test/int4-parity-fixture.test.mjs
```

Windows Chrome (test laptop): bundle `probe.mjs` with esbuild into
`checked.js`, stage `checked.js`, `runner.mjs`, `graphs/` (build
output) and `ort.wasm` into a unique scratch directory, then per fresh
launch:

```
node vprobe-runner.mjs wasm 1 1    # backend repeat timing(0/1)
node vprobe-runner.mjs webnn 1 0
```

## ORT A/B: 1.31.1 (stable) vs 1.33.0-dev.20261112-74f861c52 (dev)

Same matrix, frozen rules, graphs, seeds, threads (4) and completion
(host-tensor awaits) for both versions; only the ORT package under
test changes. Dev is installed isolated (registry tarballs extracted
to a scratch `versions/<label>/` dir, plus the matching
`onnxruntime-common` sibling the Node entry needs); product pins in
`package.json` are never edited. Pairing is verified three ways
before any arm counts: artifact manifest hashes + JS banners + WASM
version markers (`ort-ab-manifest.mjs`), re-hash at probe start
(`probe-node.mjs --artifact-manifest`), and the runtime-reported
`env.versions.web` == frozen label version (Node and Chrome pages).
The runner also refuses to launch when the staged WASM sha256
differs from the expected hash, and serves the `runtime/` WASM pair.
Requested-WebNN arms with zero MLContext dispatches or
non-`ml-tensor` outputs are BLOCKED (silent fallback), never PASS;
placement inside WebNN stays `unknown` unless the browser reports
dispatch devices.

```
# isolated installs (once)
npm pack onnxruntime-web@1.31.1 onnxruntime-web@1.33.0-dev.20261112-74f861c52
npm pack onnxruntime-common@1.31.1 onnxruntime-common@1.33.0-dev.20261112-74f861c52
# extract each web tarball to versions/<label>/ (--strip-components=1)
# and each common tarball to versions/<label>/node_modules/onnxruntime-common/

# pairing manifests (must exit 0)
node tools/vprobe/ort-ab-manifest.mjs --ort-dir versions/stable \
  --label stable --out ort-stable-manifest.json
node tools/vprobe/ort-ab-manifest.mjs --ort-dir versions/dev \
  --label dev --out ort-dev-manifest.json

# Linux WASM, twice fresh per version (separate processes)
node tools/vprobe/probe-node.mjs --graphs $GRAPHS \
  --ort-dir versions/stable --label stable \
  --artifact-manifest ort-stable-manifest.json \
  --repeat 1 --out linux-stable-r1.json
# ... r2, then dev likewise (linux-dev-r1.json, linux-dev-r2.json)

# Windows Chrome bundles (banner-checked sidecar manifests)
node tools/vprobe/ort-ab-bundle.mjs --ort-dir versions/stable \
  --label stable --out checked-stable.js
node tools/vprobe/ort-ab-bundle.mjs --ort-dir versions/dev \
  --label dev --out checked-dev.js

# Per version, stage checked.js + runner.mjs + graphs/ +
# runtime/{ort-wasm-simd-threaded.jsep.wasm,.mjs} in a unique
# test laptop scratch dir, then per fresh Chrome launch:
node vprobe-runner.mjs wasm 1 0 seeded,fp16deq,int4 stable <wasm-sha256>
node vprobe-runner.mjs wasm 2 0 seeded,fp16deq,int4 stable <wasm-sha256>
node vprobe-runner.mjs webnn 1 0 seeded,fp16deq,int4 stable <wasm-sha256>
node vprobe-runner.mjs webnn 2 0 seeded,fp16deq,int4 stable <wasm-sha256>
node vprobe-runner.mjs wasm 3 1 seeded,fp16deq,int4 stable <wasm-sha256>
#   # timing launch: 2 warmups + 5 alternating fp16deq/int4 pairs
#   # at rows=1 and rows=32 after the correctness arms
# corrupt control launches (kinds=int4corrupt) on wasm+webnn likewise.

# Verdicts + timing raw/median/p95
node tools/vprobe/ort-ab-summarize.mjs --evidence $EVIDENCE \
  --out summary.json
```

Save one Windows log per browser launch. Timing requires two distinct
WASM repeat numbers, each with a complete passing matrix in its own log,
plus both corrupt controls. The summarizer does not combine partial logs
or accept conflicting duplicate correctness records. For each shape,
it publishes statistics only from a WASM timing record with four threads,
two warmups per arm, and at least five finite, nonnegative samples per arm
paired in the recorded alternating order. Older logs without pair-order
metadata remain raw evidence; they do not produce timing statistics.

Findings (Dec 13, branch `perf/v-projection-probe`): see the dispatch
workspace STATUS.md for this probe — Windows WebNN diverges first at
`v_pre` (MatMul) in both shapes for
the seeded arm and in the serial (M=1) path for real INT4/FP16deq;
`normed` and the layout taps after `v_pre` are clean. Windows WASM
and Linux WASM pass all arms.
