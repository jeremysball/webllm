# Matched CPU decode profiling (INT4)

Diagnoses slow INT4 decode on `perf/int4-batched-prefill` (03d03c1) by
isolating, on the ONNX Runtime **WASM CPU** execution provider:

- the real INT4 decoder-layer graph and lm-head graph (decode, M=1),
- single-projection `MatMulNBits` graphs at every decode projection shape
  versus FP16 `Gemm` graphs at identical shapes (alternating paired reps),
- JS-side costs: `fillInt4Inputs`, ORT tensor create/dispose, the 64256-wide
  logits argmax scan, KV-sized copies, and a pure-JS dequant matvec.

Correctness gates run before timing is trusted: synthetic INT4/FP16
projections and a real packed projection must match the pure-JS reference
(`int4-reference.mjs`) within preregistered atol/rtol with an exact argmax,
and real layer/head runs must be bit-exact on repeat. ORT-Web discards node
profiling, so layer-internal time is isolated as layer run minus the sum of
its synthetic projection runs.

## Run

```sh
npm ci   # provides onnxruntime-web; the harness itself is offline/local-only

# 1. small committed fixtures already exist under fixtures/.
#    Real-shape fixtures (not committed) into a scratch dir:
uv run --with onnx --with numpy python tools/decode-profile/gen-fixtures.py \
  --out /path/to/scratch --shapes q,k,v,o,gate,up,down,head \
  --from-q4 /path/to/local-int4/model.model.layers.0.mlp.gate_proj.weight.q4 5120 1536 gate-real

# 2. profile (weights dir = a local INT4 export; never committed):
node tools/decode-profile/cpu-decode-profile.mjs \
  --weights-dir /path/to/local-int4 \
  --scratch-dir /path/to/scratch \
  --out results.json --threads 4 --capacities 64,1024 --reps 9
```

Options: `--threads`, `--capacities`, `--reps`, `--chain-reps`,
`--fixture-dir`, `--scratch-dir`, `--weights-dir`, `--out`.

## Regenerating committed fixtures

```sh
uv run --with onnx --with numpy python tools/decode-profile/gen-fixtures.py \
  --out tools/decode-profile/fixtures --shapes small
```

Fixtures are seeded (`numpy.default_rng`); the input vector for each fixture
is stored in its `.json` sidecar so Node runs need no Python.
