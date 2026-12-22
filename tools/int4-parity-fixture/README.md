# INT4 layer-0 parity fixture (S1/S2)

Synthetic regression fixture for the unresolved Windows WebNN
serial-vs-batched INT4 parity failure (first divergence at layer 0,
at/before the V projection; JS inputs S0 are already proven consistent
on the batched-prefill branch).

`build.py` mirrors the production graph ops (RMSNorm, V `MatMul`, KV
cut/concat) with plain fp16 `MatMul` and seeded weights, emitting
`rows1`/`rows32` graphs with taps `normed`, `v_pre`, `v_new`,
`present_value`. `test/int4-parity-fixture.test.mjs` drives ORT WASM CPU
32x chained 1-row runs vs one 32-row run and asserts bit-exact rows,
zero KV prefix, and bit-exact KV suffix.

Run it:

```
python3 -m venv /tmp/parity-venv && /tmp/parity-venv/bin/pip install onnx numpy
PARITY_PYTHON=/tmp/parity-venv/bin/python \
  node --test test/int4-parity-fixture.test.mjs
```

Without a python `onnx` the test skips explicitly.

Measured on this host (ORT WASM CPU, capacity 128): bit-exact for both
the raw (S1, no norm) and RMSNorm (S2) variants. CPU-green plus
Windows-WebNN-red at the same stage localizes the failure to device
kernel numerics; extending the builder with q/k projections, RoPE,
mask, and scores taps covers stages S3-S6 the same way.
