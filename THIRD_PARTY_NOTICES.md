# Third-party components

The vendored xterm.js and xterm addon-fit distributions retain their MIT
license files and provenance under [vendor/xterm](vendor/xterm/).

The pinned npm dependencies are installed separately with `npm ci`. Their
licenses and notices accompany each package. The direct dependencies include
Web Awesome, wllama, ONNX Runtime Web, QuickJS, and esbuild (MIT); Lit
(BSD-3-Clause); v86 (BSD-2-Clause); and Hugging Face tokenizers (Apache-2.0).

[packed-notices](packed-notices/) retains the Apache-2.0 license and attribution
for the optional converted K2 Horizon 0.9B INT4 weights. No ONNX models, model
weights, or Terminal archives are included in this source export. Other
independently obtained models and runtimes have their own terms.
