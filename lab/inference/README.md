# Handwrite a transformer in TypeScript

Start with one projection. The first milestone is a CPU reference for a
single token. The lab runs separately from Chat, needs no weights, and has
no effect on browser bundles or the selected runtime.

## First session

Use Node 24 from the repository root. Run `npm ci` once, then run

```sh
npm run lab:matvec
```

The first run should fail with “Implement matvec”. Edit only
[matvec.ts](matvec.ts) and rerun the command. It type-checks and runs four
small examples. The exercise is opt-in so an unfinished solution doesn't
block app checks.

The two rows below are packed consecutively in one Float32Array.
Each output is the dot product of one row and the input.

| Row | Weights | Input | Output |
| --- | --- | --- | --- |
| 0 | 1, 4, −1 | 2, 3, 5 | 9 |
| 1 | 0, 2, 3 | 2, 3, 5 | 21 |

Before coding, mark the index where the second row begins. Predict how
that index changes when the matrix has three rows and two columns.
If a unit-vector test fails, inspect which column came out. If only the
offset test fails, check whether the code reads outside the supplied view.

## Where this leads

1. Keep the reference. Check embedding lookup, RMSNorm, rotary positions,
   causal attention and one decoder block against small known tensors.
2. Match next-token scores on a tiny checkpoint. Compare a full forward
   pass with incremental decoding using a KV cache at every position.
3. Keep the model math shared. Put packed weight formats and accelerator
   kernels behind individual operations. Test each against the CPU results
   with documented tolerances before measuring speed.
4. Measure prompt processing separately from single-token decoding.
   Record the model, device, context, warm-up and output agreement.
   A faster kernel only matters to Chat if it improves the complete run.
