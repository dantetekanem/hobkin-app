---- MODULE ReviewStepProgress ----
\* models: packages/change-review/src/progress.ts, packages/change-review/src/types.ts, packages/change-review/src/pipeline.ts, host/src/review/assessment.ts, shared/protocol/work.ts
\* words: A review step reports units, timestamps and its terminal outcome as the pipeline advances.
EXTENDS Naturals
VARIABLES status, done, total, ended, started
\* words: These values form the complete modeled state.
vars == <<status, done, total, ended, started>>

\* words: A planned step has one estimated unit and no timestamps.
Init == status = "pending" /\ done = 0 /\ total = 1 /\ ended = FALSE /\ started = FALSE

\* words: Starting resets the end timestamp and sets the actual number of units.
\* code: packages/change-review/src/progress.ts:140
Start == status' = "running" /\ started' = TRUE /\ ended' = FALSE /\ done' = 0 /\ total' \in 0..2

\* words: Running work can expand its total to cover the completed units.
\* code: packages/change-review/src/progress.ts:146
Tick == status = "running" /\ done' \in 0..2 /\ total' = (IF total >= done' THEN total ELSE done') /\ UNCHANGED <<status,started,ended>>

\* words: A completed step receives an end time and marks all its units done.
\* code: packages/change-review/src/progress.ts:151
Finish == status = "running" /\ status' = "done" /\ ended' = TRUE /\ done' = total /\ UNCHANGED <<started,total>>

\* words: Optional work can be skipped before or during a step.
\* code: packages/change-review/src/progress.ts:154
Skip == status \in {"pending","running"} /\ status' = "skipped" /\ ended' = TRUE /\ UNCHANGED <<started,done,total>>

\* words: An interrupted or failed step receives a terminal timestamp.
\* code: packages/change-review/src/progress.ts:155
Fail == status \in {"pending","running"} /\ status' = "failed" /\ ended' = TRUE /\ UNCHANGED <<started,done,total>>

\* words: Follow the callbacks the pipeline uses.
Next == Start \/ Tick \/ Finish \/ Skip \/ Fail

\* words: Statuses and unit counts remain well formed in this bounded example.
TypeOK == status \in {"pending","running","done","skipped","failed"} /\ done \in 0..2 /\ total \in 0..2 /\ ended \in BOOLEAN /\ started \in BOOLEAN

\* words: Done means all units have been counted; no progress exceeds the total and terminal steps have end times.
HonestProgress == done <= total /\ (status = "done" => (started /\ done = total)) /\ (ended <=> status \in {"done","skipped","failed"})
====
