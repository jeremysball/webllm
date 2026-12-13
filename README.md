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

## Try Ink and Glass in Chat

With Node.js 22.13+ and Git installed, run `npm ci` and then `npm run trial`.
Open [Chat](http://127.0.0.1:18774/wllama/) and choose **Ink** next to
**New chat**. Play the sample without downloading a model. Try Edge, Cut
and Bloom at the same point in the reply. Change the glass shape or turn
off **Show reply trace** to keep the text effect alone.

After generating a response, drag the trace or choose **Inspect reply**
to replay the latest turn. Timing follows text updates from the browser
runtime, which can contain multiple tokens. The trace stays in memory
and never enters chat history or model context.

The trial loads components from the design system at
`64b3e7646bcfed4d94e2ba42d084f2069de70ce2` on `study/ink-glass`.
It looks for a sibling `../design-system` checkout with the components,
then tries a temporary fetch via HTTPS. To use another checkout,
run `LUSTREWARE_DIR=/path/to/design-system npm run trial`. Set
`LUSTREWARE_REMOTE` to use a different Git remote for the fetch.
The build checks the source hashes.
The standard build above offers Edge, Cut, Vivid and Off without the glass library.

### Share this trial with Tailscale Funnel

Run `npm run trial:funnel` on the host after `npm ci`. This makes the trial
public on HTTPS port 8443. Open the URL printed by Tailscale. The root
redirects to `/wllama/`. Leave the process running and stop it with Ctrl+C.
It refuses to use an occupied port. It only serves the generated static
app and public runtime files. Model downloads run in the visitor's browser.
Search, host files and locally prepared model exports are excluded.
The regular Pages package stays separate.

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
- **Appearance:** Chat defaults to Lexica Ultralegible for reading. Saved
  font choices still apply. See [font provenance](vendor/fonts/PROVENANCE.txt)
  for the bundled faces and licenses.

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
