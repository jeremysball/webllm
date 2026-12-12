# TODO - 12/12/26

// use [] and [x] to mark tasks complete

- Terminal download should show a list of releases and the releases should
  explain what is in them / what is different
- Whilst starting Linux I would like to see the kernel boot log
- I want to ensure that all performance considerations are taken into account
everything on its own worker thread where possible and where it makes sense

---

Priority / Existing Workstreams

Work State Next
01. Wllama/runtime diagnostics Live, partial. Runtime phases and Copy diagnostics shipped. The reported model-not-found error is still unexplained. Trace the actual OMP provider and model error.
02. Terminal installer Live. Fresh GitHub install and reload verified. Keep installer failures separate from Linux and model failures.
03. Shared picker and Prepare Draft #8. Both review findings fixed and pushed. Real Chat GGUF worked; Linux booted during download and attached K2 afterward. Verify a real OMP reply and WebNN before sign-off. The OMP stall also reproduces on main.
04. GGUF cache safety Partial. #8 fixes the wrong-size retry loop. The old cancellation patch was rejected. Prove cancel and retry preserve valid files across tabs.
05. Linux boot logging Unrecovered. Prior candidate documented, not on GitHub. Recover the patch and verify phase labels, Stop, and Retry against real Linux boot.
06. VM responsiveness / serial batching Tailnet preview (<https://prometheus.bass-procyon.ts.net:8770/webllm/>). Linux boot and shell read passed. No measured speedup yet. Compare keypress-to-echo and burst output before and after batching.
07. OMP streaming v2 Tailnet demo (<https://prometheus.bass-procyon.ts.net:8770/stream/>). Early output and cancellation work with a simulated model. Integrate the actual guest and measure first visible output from real OMP.
08. Guest tools Partial. BusyBox basics, including ls, shipped. Fish, ripgrep, and fd did not. Recover and boot-test the optional tool pack.
09. Writable folders and rollback Prototype. Browser-owned rollback passed; a real mounted folder hasn’t. Test binary restore, external edits, and interruption on a real mount.
10. Client INT4 conversion / FP16 parity Partial. INT4 packing proved on a tensor slice; no full WebNN run. Pages FP16 parity is open. Run cold conversion, warm reuse, and generation on a WebNN-capable device.
11. Slow WebNN decode / ONNX CPU Open. No measured decode fix. The comparable WASM test failed at prefill allocation. Run host-vs-resident KV with the same graph and prompt; verify the actual device.
12. Xet Prototype, no PR. Transport trial only. Verify full-file reconstruction by hash, cancellation, warm reuse, and fallback in a browser.
13. Compact elapsed timestamps Merged and deployed. No new coding work unless the display still differs from :03, :10, 1:04.
14. Generation controls Unrecovered. Prior GGUF controls candidate documented; no branch or PR verified. Recover the commit and verify defaults, persistence, and Stop.
15. Markdown Scoped, not built. Add safe rendering for completed replies without changing streaming or copy.
16. Font Atlas / Offhand / Register Partial. Offhand and hinting shipped. The larger atlas candidate is unrecovered; Register is still out of Pages. Recover the atlas, then test both Offhand reading cuts and bulk download offline.
17. Spectrum glow and selection Partial. Existing hover shipped; faster motion, selected glow, and text scrim are not verified live. Check contrast in both themes, plus touch and reduced motion.
18. Lit / Web Awesome / TypeScript Partial. Several UI slices shipped. Settings depth candidate exists locally; app controller and adapters still need work. Verify the recessed-field Settings pass, then migrate the remaining slices.
19. Search Blocked. Provider probe hit a rate limit; no production endpoint. Prove real results through a bounded provider connection before wiring the UI.
20. Terminal internet Design only. No guest network service deployed. Define authenticated public-internet egress with private destinations blocked.
21. Pages publishing Live from public main. Private authoring → public Pages is not automatic. Finish the source-only export PR workflow.
22. Review Axi / merge protection Protection live. GitHub requires review but doesn’t enforce Axi’s identity. #8 has no sign-off. Keep exact-head Axi sign-off; add a check that enforces it.
23. Tabrun naming Name picked. Public app and repo still say WebLLM. Rename visible labels separately from URLs and storage.
