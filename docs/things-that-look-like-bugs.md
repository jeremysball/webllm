# Things that look like bugs

## Activity stamp and metrics line can differ by one second

**What you see.** A first token at 2.96 s shows `:02` in the generation
activity list, while the metrics line says `First token 3.0 s`. "Done" at
9.96 s shows `:09` next to `10.0 s elapsed`.

**Why it is deliberate.** Row stamps floor to whole seconds from the run
origin and never change after the row is written. The metrics line rounds
to tenths and keeps updating. They answer different questions: which second
did this event start in, and how long has the run taken.

**What would make it a real bug.** A stamp that moves after its row is
created, a stamp that follows the wall clock instead of the run origin, or
a stamp more than one second away from the same event's metrics value.

## OMP says "Model not prepared" while Chat shows its model as cached

**What you see.** Chat says `K2 Horizon 0.9B Q8 is cached on this device`
and Linux is ready, yet the runtime diagnostics list `OMP · Model not
prepared` and OMP answers `no browser K2 model is loaded`.

**Why it is deliberate.** Chat and OMP run separate Wllama workers, and
Terminal only accepts the Q4 build (`terminalModelId` in `public/app.js`).
A cached Q8 file satisfies Chat, not OMP. The diagnostics name both sides:
Chat has Q8 saved, OMP needs Q4. Nothing here changes which model Terminal
uses.

Chat's saved models come from a read-only listing at startup
(`readSavedGGUF` in `public/components/prepare-gguf.ts`), so the
explanation does not depend on Chat having been prepared in this session. If
that listing fails, the diagnostics say `Chat saved-model state was not
checked this session` instead of implying nothing is saved.

**What would make it a real bug.** OMP reporting `ready` with no loaded
Wllama instance, `not prepared` after `Prepare K2 Q4` finished, or the
explanation missing when the required and cached models differ.

## The Downloading and Saving phases come from byte counts

**What you see.** The phase moves from `Downloading` to `Saving to browser
storage` when the last byte is reported, before Wllama returns.

**Why it is deliberate.** Wllama streams into browser storage and only
reports `loaded` and `total`. When `loaded` reaches `total`, the remaining
work is closing the files and writing metadata, so a disk-full error at that
point is recorded as `failedDuring: saving`. The split is derived, not an
event Wllama emits. After the failure the phase reads `Failed` (or
`Canceled` for a stop), not the in-flight phase.

A saved model is the exception: Wllama reports a cache hit as one progress
event with `loaded` equal to `total`, so Chat checks the saved models first
and records `cache-hit` without ever entering Downloading or Saving.

**What would make it a real bug.** A failure before the last byte labelled
`failedDuring: saving`, a saved model passing through Downloading, or a
failed save that clears another model, chats or project files. Preparation
removes none of those. It does let Wllama's own download retry replace the
partial or size-mismatched file for the same URL (wllama 4.0.0
`src/cache-manager.ts`: it deletes the file on a size mismatch and before a
fresh resumable download, and a stream write truncates at its offset). That
file belongs to the download in progress.

## The storage quota in diagnostics is only a hint

**What you see.** Diagnostics show `quotaHint` with usage and quota bytes,
while a save can still fail with "No space available for this operation"
well below that quota, or succeed above it.

**Why it is deliberate.** `navigator.storage.estimate()` is an
approximation that browsers round, cap or hide, and it does not count free
disk space. It is labelled `estimate only, not a limit` and left out when
the browser gives none.

It is read ahead of time (when the panel connects, and again after each
copy), never during the click. The copy writes to the clipboard before any
await so it still counts as part of the click. The consequence is that the
very first copy can lack `quotaHint` if the estimate has not returned yet,
and a copy shows the estimate from the previous read. Unverified: that
ordering is meant to keep Safari's user-activation rule satisfied, but it
has not been exercised in a real Safari.

**What would make it a real bug.** Preparation refused or started based on
the estimate, or the estimate shown without its label.

## OMP shows no prefill, first-token or decode time

**What you see.** Chat diagnostics list prefill, first token and decode.
OMP lists only inference and first visible output, and only after a reply
was delivered to the terminal.

**Why it is deliberate.** The OMP bridge calls `createChatCompletion`
without streaming, so there are no per-token events to time. Unknown fields
are omitted rather than guessed. First visible output is the first terminal
output after delivery, an approximation of what you saw.

**What would make it a real bug.** Streaming-only fields filled for OMP with
estimates, or a first-output time recorded before delivery.

## Chat diagnostics have no provider until a run starts

**What you see.** Right after opening the page, the Chat entry in the copied
diagnostics has no `provider` field, while OMP always says `wllama`.

**Why it is deliberate.** Chat can run on Wllama or on an ONNX Runtime
backend, and nothing chooses between them until you start a run. The field
is omitted rather than guessed. It becomes `wllama` or `onnx-runtime` once
a backend is selected. OMP only has the Wllama bridge, so its value is
fixed. Loaded-model state is cleared when the engine exits, and when a
prepare starts with no engine loaded. A prepare while a model is still
loaded keeps it, and the preparation ends in `ready`. So a failed switch
after the engine exited does not keep reporting the old model.

**What would make it a real bug.** `wllama` reported for Chat before any
backend was selected, `onnx-runtime` never appearing after an ONNX run, or
a loaded model still listed after the engine exited.

## A failed Terminal install still shows the old runtime as installed

**What you see.** After "Download and install from GitHub" or "Import
Terminal ZIP" fails, the panel prints the failure but keeps saying
`Installed runtime: omp-read-1` (or `No Terminal runtime installed.` on a
fresh browser) instead of reflecting the attempt.

**Why it is deliberate.** An install checks the ZIP in memory first (the
`extract` and `hash` stages), then writes every file and the installed marker
in one IndexedDB transaction (`commit`). A failure at any stage aborts before
or inside that transaction, so nothing from the attempt becomes visible and
a package that was already valid is left as it was. The version line is only
refreshed after a successful action.

**What would make it a real bug.** A failed attempt that changes the version
line, makes `status()` report the attempted version, or leaves some assets
of the attempted version readable.

## The failure text names the raw error, but Copy diagnostics does not

**What you see.** The install panel can print wording from the browser, such
as a quota message, while the copied diagnostics for the same failure hold
only `{"stage": "commit", "errorClass": "QuotaExceeded"}`.

**Why it is deliberate.** The panel text is for the person at the screen, and
the browser's own wording helps them. The diagnostics are meant to be pasted
elsewhere, so they keep only a stage from a closed list and a class from a
closed list. Neither can carry a path, URL or message. Throws that carry no
wording (an empty message, a string, `undefined`) fall back to a sentence for
the error class, never a blank.

**What would make it a real bug.** A message, path or URL in the copied
diagnostics, or an empty text after the failure label.

## Canceling a download leaves the last install failure in the diagnostics

**What you see.** After a failed install, starting a download and pressing
Cancel leaves the earlier failure in the copied diagnostics.

**Why it is deliberate.** The record means "the most recent install that
failed". A cancel is not a failure, and it did not install anything, so it
neither replaces nor clears the record. Only a successful install clears it.

**What would make it a real bug.** A cancel recorded as a failure, or a
successful install that leaves the old failure in place.
