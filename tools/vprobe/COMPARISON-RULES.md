# V-projection probe: frozen comparison rules

Frozen before any Windows or Linux probe result is observed (this commit
precedes the builder/matrix runs). These rules are never widened after
results. A reproduced numerical FAIL is a valid outcome.

## Two separate reports, never folded together

1. **Exact equality** — fp16 bit patterns compared elementwise
   (`compareExactBits` in `reference.mjs`). Reported as `diff` count and
   `exact: true/false` for every serial-vs-batched tap comparison.
   Bit-exactness is the expectation on one CPU EP (same kernel, M=1 vs
   M=32 row-wise); on WebNN it is a reported fact, not the acceptance
   gate.
2. **Numerical acceptance** — each path vs an independent float64
   reference (`compareToRef`). Every element must satisfy
   `|actual - ref| <= atol + rtol * |ref|`; reported as `maxAbs`, `mae`,
   `maxRatio` (max of `err / (atol + rtol*|ref|)`, pass iff `<= 1`), and
   the first violating index. A tap is numerically accepted iff
   `maxRatio <= 1`. Exact and numerical verdicts are recorded side by
   side; neither implies the other.

Serial-vs-batched is judged numerically with the batched values as the
elementwise reference in the same `atol + rtol*|ref|` form, and also
reported exactly. Where the two disagree, the per-tap path-vs-reference
verdicts decide which path drifted.

## Frozen tolerances

| tap | atol | rtol |
|---|---:|---:|
| `normed` (RMSNorm output) | 0.002 | 0.01 |
| `v_pre`, `v_new`, `present_value` (projections/KV) | 0.004 | 0.01 |

Justification, fixed against the reference before observing probe
results:

- The reference is float64 end-to-end from the exact fp16 inputs and the
  independently unpacked weights, so it is strictly more precise than
  every arm under test. fp16 rounding alone contributes at most half an
  ULP (ULP(1.0) = 0.00098, ULP(2.0) = 0.00195, ULP(8.0) = 0.0078); the
  `normed` atol covers a few fp16 ULP at unit magnitude plus fp32
  intermediates, and the 1% rtol covers magnitude scaling.
- Prior CPU gates on this codebase (dec13-profile STATUS): real packed
  INT4 gate projection (5120x1536) matched a JS reference at maxAbs
  0.0010; small INT4 0.0005, small FP16 0.0007. The V projection has the
  same K=1536 accumulation length. The projection atol 0.004 is ~4x the
  measured CPU gate spread, allowing cross-backend (WebNN fp16 kernel)
  accumulation differences while remaining far below the observed
  Windows full-model layer-0 divergence scale context (V max diff
  0.0098 in layer0 evidence is *above* this atol at small magnitudes,
  so a reproduction of that size at `v_pre` will register as a
  numerical failure, not pass) — see baseline criterion below.
- fp16 has ~3 decimal digits; rtol 0.01 is roughly 8 fp16 ULP relative.
  Anything inside this band is indistinguishable from legitimate
  accumulation-order noise; anything outside is a real divergence.

## Deliberately corrupted control (must fail)

The `int4corrupt` arm flips both nibbles (`^= 0x88`) of the first 64 code
bytes of V-projection row 0 (128 codes). Frozen expectation: it **fails**
numerical acceptance against the clean float64 reference with
maxAbs > 0.05 on that same serial or batched reference comparison. A
smaller mismatch, equality at 0.05, or missing error magnitude cannot
certify the control or unlock timing results. The same control exists at unit level in
`test/vprobe-reference.test.mjs`.

## Baseline symptom criterion (Windows WebNN, real INT4, norm variant)

Reproduced iff the isolated layer-0 V probe shows, serial-vs-batched at
`v_pre` (or earlier tap `normed`): `diff > 0` **and** numerical failure
under the frozen rule (maxRatio > 1 with batched as reference), in at
least one of the two fresh repeats, with the positive corruption/control
arms behaving as frozen. Bit differences inside tolerance are reported
as reproduction of drift but not of a numerical failure. Nonreproduction
is reported as such; the saved full-layer-0 evidence in
inference-perf `report.md` is not relitigated either way.

## First divergent stage

Taps in graph order: `normed` -> `v_pre` -> `v_new` -> `present_value`.
The first tap whose path-vs-reference verdict fails (per path) is the
first divergent stage for that path. `v_pre` pass + `v_new` fail =
data-layout (reshape/transpose) fault, not arithmetic. All taps passing
on the isolated graphs, with the full layer still diverging, points
downstream of the V projection (recorded, not chased beyond one
downstream tap per the brief).

## Timing rule (Windows WASM, item 5)

Timing runs only after the correctness matrix on that backend; arms that
failed numerical acceptance get no throughput claim (raw numbers still
recorded and labelled). 2 warmups, then >= 5 alternating fp16deq/int4
pairs at each shape (rows=1, rows=32), 4 WASM threads, host-tensor output
readiness (awaited `run` result). Report median and every raw paired
delta. This measures isolated projection latency in Chrome WASM; it is
not the earlier Windows WebNN full-model decode step.
