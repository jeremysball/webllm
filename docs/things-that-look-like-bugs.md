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
