# Pinned GitHub INT4 assets

The app uses this exact
[manifest](https://raw.githubusercontent.com/jeremysball/webllm-int4-assets/5be7df04c9fcadd130881f67889710cf7627ba09/k2-horizon-09b-int4-v1/manifest.json)
and
[transport map](https://raw.githubusercontent.com/jeremysball/webllm-int4-assets/5be7df04c9fcadd130881f67889710cf7627ba09/k2-horizon-09b-int4-v1/transport.json).
Neither file points the app at a moving branch, a GitHub Pages site,
or the app origin. INT4 downloads start only after an explicit
Prepare Model action. Complete previously prepared caches work
before downloading either file.

## Package a matching local export

```sh
node scripts/stage-github-int4.mjs NEW_PACKAGE_DIRECTORY
```

This stages, but does not publish, the known 257 model and tokenizer
files (753,487,285 bytes). Their manifest is unchanged. GitHub blocks
ordinary Git blobs above 100 MiB, so the 197,394,432-byte embedding is
split into three pinned parts of at most 64 MiB. No other tensor changes.
The request directory also contains the transport map, license, and
derivative-export attribution. No app code, Terminal, credentials, or
project files belong in the asset repository.

The browser checks the exact manifest and map first, uses credentialless
CORS requests with no referrer, and rejects redirects. For bodies up to 4 MiB it uses Subresource Integrity. Larger bodies use
bounded CORS range requests and must match their pinned whole SHA-256
before they can be cached. This avoids browser connection resets on
large GitHub responses without weakening the checksum. The browser
also validates the ordered embedding's full
original length and SHA-256 before returning bytes to the cache writer.
A failed request never starts a Hugging Face conversion.

## Different paths

The explicit Hugging Face INT4 conversion can read about 2.16 GB. It
still expects app-provided metadata if the saved tokenizer files are
missing. FP16 ONNX similarly needs the graph and tokenizer, which the
service worker normally saves. The GitHub INT4 package includes both
tokenizer files and needs no FP16 graph or app-origin weights manifest.
Loading ONNX WebNN and running chat can require the independently saved
runtime; Prepare itself does not run the model. Explicit app updates and
online tools remain independent from this model source.
