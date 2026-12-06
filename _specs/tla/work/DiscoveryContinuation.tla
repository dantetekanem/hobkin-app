---- MODULE DiscoveryContinuation ----
\* models: packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/watcher.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/reads.mjs
\* words: A discovery run finishes only when its persisted folder inventory is complete, not merely because the process exited cleanly.
EXTENDS Naturals
VARIABLES view, remaining, last
\* words: These values form the complete modeled state.
vars == <<view, remaining, last>>

\* words: The first discovery has two folders left to account for.
Init == view="ready" /\ remaining=2 /\ last="start"

\* words: The director records a running attempt; an unfinished attempt can be resumed.
\* code: packages/hobkin/src/cli/work/director.mjs:728
Start == view \in {"ready","interrupted","continuing"} /\ view'="running" /\ last'="run" /\ UNCHANGED remaining

\* words: Completing a folder advances the saved inventory.
\* code: packages/hobkin/src/cli/work/store.mjs:525
Visit == view="running" /\ remaining>0 /\ remaining'=remaining-1 /\ last'="visit" /\ UNCHANGED view

\* words: A clean exit is finished only when the known folder list has no entries left.
\* code: packages/hobkin/src/cli/work/director.mjs:770
Complete == view="running" /\ remaining=0 /\ view'="finished" /\ last'="complete" /\ UNCHANGED remaining

\* words: With work left a clean exit continues if allowed, or records unfinished.
\* code: packages/hobkin/src/cli/work/director.mjs:773
Incomplete == view="running" /\ remaining>0 /\ view' \in {"continuing","unfinished"} /\ last'="incomplete" /\ UNCHANGED remaining

\* words: An app shutdown preserves the unfinished folder list for another start.
\* code: packages/hobkin/src/cli/work/director.mjs:788
Interrupt == view="running" /\ view'="interrupted" /\ last'="interrupt" /\ UNCHANGED remaining

\* words: A failed worker is not a finished discovery.
\* code: packages/hobkin/src/cli/work/director.mjs:765
Fail == view="running" /\ view'="failed" /\ last'="fail" /\ UNCHANGED remaining

\* words: Advance through one known inventory; rate and scheduling choices are external.
Next == Start \/ Visit \/ Complete \/ Incomplete \/ Interrupt \/ Fail

\* words: The visible outcomes and remaining counts are bounded.
TypeOK == view \in {"ready","running","finished","continuing","unfinished","interrupted","failed"} /\ remaining \in 0..2 /\ last \in {"start","run","visit","complete","incomplete","interrupt","fail"}

\* words: Completion requires an empty list; an incomplete exit retains a nonempty one.
NoFalseFinish == (view="finished" => remaining=0) /\ (last="incomplete" => remaining>0)
====
