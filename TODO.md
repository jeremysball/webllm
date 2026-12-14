# TODO - 12/12/26

Reconciled 2026-12-12 against origin/main at d870220 and PRs #1 to #10.
Browser OMP line imported and merged in PR #9; baseline hygiene in PR #10.
PR #8 (feat/dot-shared-prepare) is still open. Remote branches for merged
PRs #1, #2, #3, #6 and #7 still exist and can be deleted.

// use [] and [x] to mark tasks complete

- Terminal download should show a list of releases and the releases should
  explain what is in them / what is different
- Whilst starting Linux I would like to see the kernel boot log
- I want to ensure that all performance considerations are taken into account
everything on its own worker thread where possible and where it makes sense

---

Priority / Existing Workstreams

Work State Next
01. Wllama/runtime diagnostics Live, partial. Runtime phases and Copy diagnostics shipped. Model-not-found traced 2026-12-12: a valid-but-catalog-wrong-size cache entry was re-selected on every retry (wllama downloadModel returns it unfetched) and failed inside loadModel with a raw wllama error. Fixed in PRs #16/#17, completed by the prepare-gguf fold. The separate real-OMP-turn stall (also on main, PR #8 recheck) remains open under #07.
02. Terminal installer Live. Fresh GitHub install and reload verified. Keep installer failures separate from Linux and model failures.
03. Shared picker and Prepare Draft #8. Both review findings fixed and pushed. Real Chat GGUF worked; Linux booted during download and attached K2 afterward. Verify a real OMP reply and WebNN before sign-off. The OMP stall also reproduces on main. PR #8 is still open at reconciliation; it needs exact-head Axi sign-off (see 22) before merge.
04. GGUF cache safety Partial. Wrong-size retry loop fixed on main in PRs #16/#17 plus the prepare-gguf fold (scoped to the mismatched URL only, verified by test/gguf-cache-recovery.test.mjs, test/cache-gguf.test.mjs and test/prepare-gguf-disk-full.test.mjs). Cancellation already aborts via the threaded signal and invalid partials fail validate(). Cross-tab concurrent download is still unproven; no code path removes another model files.
05. Linux boot logging Unrecovered. Prior candidate documented, not on GitHub. Recover the patch and verify phase labels, Stop, and Retry against real Linux boot.
06. VM responsiveness / serial batching Tailnet preview (<https://prometheus.bass-procyon.ts.net:8770/webllm/>). Linux boot and shell read passed. Baseline measured 2026-12-12 (echo median 65 ms incl. harness polling; 159 KB burst 5.4 s guest-bound; max long task 419 ms one-time WASM compile) in docs/performance-baseline.md. Compare after any batching change.
07. OMP streaming v2 Tailnet demo (<https://prometheus.bass-procyon.ts.net:8770/stream/>). Early output and cancellation work with a simulated model. Integrate the actual guest and measure first visible output from real OMP.
08. Guest tools Partial. BusyBox basics, including ls, shipped. Fish, ripgrep, and fd did not. Recover and boot-test the optional tool pack.
09. Writable folders and rollback Prototype. Browser-owned rollback passed; a real mounted folder hasn’t. Test binary restore, external edits, and interruption on a real mount.
10. Client INT4 conversion / FP16 parity Partial. INT4 packing proved on a tensor slice; no full WebNN run. Pages FP16 parity is open. Run cold conversion, warm reuse, and generation on a WebNN-capable device. Attempted 2026-12-12 with K2_TEST_INT4=1 test/real-int4.test.mjs: failed in this environment at the offline-ready wait (status never reached Ready for offline use), before any conversion ran. WebNN device run still pending.
11. Slow WebNN decode / ONNX CPU Open. No measured decode fix. The comparable WASM test failed at prefill allocation. Run host-vs-resident KV with the same graph and prompt; verify the actual device. Baseline note 2026-12-12: no WebNN device in the measurement environment; unit probes pass (docs/performance-baseline.md).
12. Xet Prototype, no PR. Transport trial only. Audited 2026-12-12: no Xet code exists in this repo or the snapshot source tree, so there is no trial to verify in-browser yet. Verify full-file reconstruction by hash, cancellation, warm reuse, and fallback in a browser once a prototype lands.
13. Compact elapsed timestamps Merged and deployed. No new coding work unless the display still differs from :03, :10, 1:04.
14. Generation controls Implemented 2026-12-12. Settings Generation panel: temperature (0 to 2), top P (0.05 to 1), max output tokens (16 to 4096), persisted in localStorage webllm-generation-options, forwarded as temp/top_p/max_tokens to GGUF chat via completeChat. ONNX generation keeps its own sampling (labeled in UI). Stop behavior unchanged.
15. Markdown Scoped, not built. Add safe rendering for completed replies without changing streaming or copy. Still pending; bundled-local renderer only, no CDN.
16. Font Atlas / Offhand / Register Partial. Offhand and hinting shipped. The larger atlas candidate is unrecovered; Register is still out of Pages as a selectable reading font. Recover the atlas, then test both Offhand reading cuts and bulk download offline. Verified 2026-12-12: scripts/package-pages.mjs runs (66 files) after fixing shell-files drift (missing offhandFontFiles export, small-hint allowlist, linux/onnx runtime entries) and build.mjs clean-checkout tolerance (absent FP16 export, INT4 layout and bundled Linux files no longer fail the build; Pages CI builds from a clean clone). RegisterPress-Regular.woff2 is embedded as a data URI into the bundled HTML foundations CSS by build.mjs, so it ships in the Pages package inside index.html; it is still not a selectable reading-font option.
17. Spectrum glow and selection Partial. Existing hover shipped; faster motion, selected glow, and text scrim are not verified live. Check contrast in both themes, plus touch and reduced motion.
18. Lit / Web Awesome / TypeScript Partial. Several UI slices shipped. Settings depth candidate exists locally; app controller and adapters still need work. Verify the recessed-field Settings pass, then migrate the remaining slices. Known stale selector: test/terminal-ui.test.mjs uses #model, but the control is webllm-runtime-picker (wa-select, no id); fix selectors during this migration.
19. Search Blocked on endpoint details. Decided 2026-12-12: a Cloudflare Worker search endpoint already exists on the user side; wire the client to it once its URL and response shape are provided. Prove real results through a bounded connection before wiring the UI. Terminal hosting decided same day, superseded later: terminal files are already hosted as a GitHub release, so no Google Drive anywhere in the Terminal flow; the Drive two-part import path was removed and single-ZIP import plus GitHub download remain. ONNX conversion stays on device.
20. Terminal internet Design only. No guest network service deployed. Define authenticated public-internet egress with private destinations blocked.
21. Pages publishing Live from public main. Private authoring → public Pages is not automatic. Finish the source-only export PR workflow. Update: pages.yml and scripts/package-pages.mjs are on main (preserved through the PR #9 import merge). Verified 2026-12-12: clean-checkout build (no onnx-export, no public/linux; build.mjs tolerates absent FP16 export, INT4 layout stub, missing runtime files) plus package-pages produces the allowlisted 66-file artifact. A CI pages.yml run is still worth confirming on the next Pages deploy.
22. Review Axi / merge protection Protection live. GitHub branch protection on main already requires 1 approval with dismiss-stale-reviews and require-last-push-approval (exact-head). Axi approvals are submitted via the review-axi GitHub App. The Browser OMP workflow identity step demands workflow_ref on refs/heads/omp-compat-policy, which pull_request events can never produce; the omp-compat-policy branch was created 2026-12-12 from main, and the step still fails by construction on PRs (run 49033786589) because this personal repo has no org ruleset to bind the workflow by ref. Keep Axi approval plus admin merge; PR #8 still has no release sign-off (held for real OMP turn and WebNN, per its Axi recheck).
23. Tabrun naming Visible labels renamed 2026-12-12: index.html title and h1 read Tabrun; README title updated. URLs (/wllama/), storage keys, element names, manifest (already K2 Horizon) and repo name unchanged, per the separate-from-URLs/storage constraint.

## Browser runtime investigation

- [ ] Evaluate WASIX for shared command-line tools. Prove a browser Xet
  download, a WASIX command and wllama can read the same multi-GB OPFS
  model without a second full copy. Measure cold start, disk, peak memory
  and throughput. Keep Fetch, WebNN, WebGPU and inference browser-native.
  Preserve the static PWA boundary. No required WISP relay or backend.

## Browser OMP compatibility

- [ ] Reach zero upstream source transforms. Inventory every onLoad rewrite
  and document its reason, test and removal condition. Prefer upstream
  options, bundle-time module resolution and runtime adapters. Request
  upstream hooks for hardwired behavior. Preserve security checks.
- [ ] Verify the pinned sources and fail CI on unexpected rewrites. On
  Sisyphus verify CLI tools, terminal, project isolation and offline use
  in the static PWA before retiring each exception.

[Decision record](https://docs.google.com/document/d/1Bn9AeIeX5yUUi5rcgxGNuOg1qLolDcBuq0UPssMdszY/edit?usp=drivesdk)
