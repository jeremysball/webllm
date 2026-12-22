# Tailscale handoff: architecture and acceptance test

## Invariant

Treat the WebLLM app origin on Tailscale as unavailable after handoff.
The saved app and prepared local workflows must not depend on a later
request to that origin. Hand the local job everything it needs first:
its prepared runtime, model, task inputs, and scoped project access.

This is an origin boundary, not an internet ban. Direct user-chosen
asset workflows can still work independently: Hugging Face model
downloads, the pinned GitHub INT4 and terminal packages, and local
ZIP import. Do not infer app-origin reachability from
`navigator.onLine` or from another site working.

## How the app satisfies it

- The service worker (`public/sw.js`) saves the full app shell and
  the non-Linux runtime files into versioned caches at install time.
  Interrupted saves keep finished files and resume on retry.
- Prepared Browser OMP checks the saved service worker release
  before starting (`public/components/omp-session/offline.ts`). A
  mismatch stops with a repair message instead of a late failure.
- Model files live in their own caches (`k2-horizon-onnx-v1`,
  content-addressed runtime cache). A prepared model loads with the
  app origin unreachable.
- The fetch handler serves shell, bundle and runtime requests from
  cache. Network fallback on a cache miss only matters before
  preparation completes.
- `public/pwa.ts` consults `navigator.onLine` in one place only:
  gating the optional update check, which is an online-only flow
  outside prepared jobs. The offline-setup retry is not gated on
  `navigator.onLine` (audited 2026-12-12): readiness comes from
  service worker state, never from `navigator.onLine`. The
  `online` event and the Retry link also re-run setup checks.

## Prepare before disconnecting

1. Open the app while the origin is reachable and let offline setup
   finish ("App saved for offline use").
2. Prepare the model and terminal packages the local job needs.
3. For Browser OMP, grant the project folder and complete Prepare
   K2 Q4 so runtime and model are saved locally.

## Acceptance test

Automated, in Chromium with the origin blocked after preparation:

- `test/offline.test.mjs`: interrupted saves resume, slow transfers
  report byte progress, and Linux boots after a cold offline reload
  with no controller on first navigation.
- `test/omp-shell-offline.test.mjs`: the prepared OMP shell runs
  with the saved release while the origin is unreachable.

Manual equivalent: prepare everything, block only the app origin
(leave other hosts reachable), reopen the saved app, and finish the
prepared job. Success means no request to the app origin is needed
at any step after preparation. Failure must name the missing piece
so it can be repaired, not fail silently mid-job.

## Scope notes

- Explicit app updates are a separate, online-only flow and are not
  part of a prepared local job.
- Asset downloads the user starts explicitly (Hugging Face, pinned
  GitHub packages) are independent of the app origin and may run
  before or after handoff; they never substitute for app files.
