# Tabrun browser workbench

Chat runs in the browser using a local model. The app server serves files; it
does not run inference. Use **Menu → Settings** to choose and prepare a model.
Chat does not give the model project files or execute tools. Terminal is a
separate workspace with its own explicit folder access.

## Start from source

Use Node.js 22.13+ (validated with Node.js 26) and npm. Run:

```sh
npm ci
npm run build
npm start
```

Open [the local app](http://127.0.0.1:18774/wllama/) in Chromium. The GGUF/Wasm
backend is available without model, Linux, or font files in the checkout.
Select **Prepare model** for an explicit first download from its pinned public
model host. No weights are bundled. WebGPU support depends on the browser and
device.

`npm test` runs the lightweight, deterministic tests with no model downloads.
`npm run check:ui` runs strict TypeScript, ESLint, and the separate type and
80-column analyzer. Extended browser tests in `test/` may require Chromium
and separately provided runtime/model fixtures. Use `SOURCE_DATE_EPOCH` in
Unix seconds to make the build timestamp reproducible.

## Optional local assets

- **Terminal:** Open **Menu → Settings → Terminal packages** to download the
  pinned runtime package from GitHub, or import a compatible verified ZIP.
  The downloaded package, Linux guest, and files stay within the browser.
  The terminal shell can run without a model; local OMP prompts require a
  compatible prepared GGUF model.
- **ONNX:** The ONNX options in this export are disabled until a complete
  matching FP16 export is supplied in `onnx-export/k2-horizon-0.9b-fp16/`
  before running the build and the server. Keep the model graph, tokenizer
  files, and external weight files together. WebNN features also need browser
  support. The optional browser INT4 conversion uses its own layout inputs.
  Model export inputs and notice text are included; model weights are not.
- **Appearance:** This source edition uses system fonts. It does not include
  the custom typefaces, deployment-specific styles, or private links from
  other WebLLM deployments.

Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
No project software license has been selected.

## GitHub Pages edition

The [public web app](https://jeremysball.github.io/webllm/) is built and
published automatically when a reviewed change reaches this repository's
`main`. It includes the current browser Chat, grouped GGUF model picker,
Settings, Terminal, and photo edge detection under Toys. The public bundle
uses system headings and redistributable open reading/mono fonts. It does not
host model weights, local ONNX exports, the Linux/OMP guest, or private fonts.
The app's service worker establishes the isolation needed by compatible
browsers. It may reload the app once for this on first visit.
The selected GGUF model downloads from its named Hugging Face source when
you choose Prepare, and inference runs in the browser where supported.
Pages runs on a different origin from any previous install, with separate
browser storage and saved models. No account data is migrated.

### Afterlight trial

Use #glass=undertow, #glass=eclipse, #glass=echo or #glass=original.
Tune glass adjusts bloom, motion and intensity. Preview reply runs a
local four-second sample. Real loading always takes precedence.
The glass itself still opens model settings. Run
`node scripts/check-model-glass.mjs` to check the bundled component
and renderers. Pass a checkout of Lustreware Glass as the argument to
compare both copies. Update the revision and hashes together.

Under Tune glass, Overdrive offers independent Motion, Color and Glass.
Use All to switch the whole set on or off. Reset clears overdrive and
restores the sliders while retaining the chosen finish. Try
`#glass=undertow&drive=all` or `#glass=eclipse&drive=color,glass`.
Motion stops when the lens is hidden, when the motion slider is zero or
when reduced motion is requested. A still orbit remains in the latter cases.

### Living glass

The wide model switch uses a folded sheet of glass over Ink Tank.
The smaller seal stays by the composer during conversation. The
writing edge responds to typing, measured transfer progress, prompt
processing and output arrival. The small trace by an answer counts
arrivals in 125 ms bins ending at the latest output event. A callback
can contain reasoning or multiple tokens. Completed traces are local
to the page and disappear when the page reloads.

Facet uses Silver for empty or blocked drafts and Ember when a trimmed
message is ready. The model finish remains independent. Run
`node scripts/check-facet.mjs URL` for draft restoration, starters,
whitespace and submission without downloading weights.

Run `node scripts/profile-glass.mjs URL` against a running build, giving
the full app URL without a fragment. Use `--live` for a real CPU reply
in a fresh browser context. This downloads K2 Horizon 0.9B Q4
(about 635 MiB) and stops the reply after up to eight seconds of
sampling. The default preview needs no model. Both runs measure
animation callback intervals, composer draws and Chromium DrawFrame
events at 390 by 844 CSS pixels with device scale factor 2.

Aim for at least 60 FPS while animating. Check the long intervals as
well as the average. Idle, reduced motion and hidden surfaces can rest.
On a shared Linux software renderer the preview reached 60.1 DrawFrame
events per second after caching the glass sheets. A simultaneous build
and test run brought it down to 33.7. Live CPU inference measured 58.4
in one run and 49.2 under load. These traces measure browser work.
Physical display cadence and touch latency still need device testing.

### Experimental INT4 prompt batching

The default processes one token at a time. Append `?prefill=32` to the
app URL to try the causal 32-row WebNN path. Compilation or allocation
failure can fall back to single-token execution. Check promptBatchSize
in the diagnostic report. Compare identical inputs and weights before
using timing results. Windows numerical parity remains unverified.
