---- MODULE GoalCountDisplay ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/goals.mjs
VARIABLES owned, status, paused
vars == <<owned, status, paused>>
\* words: These are the task record states represented in the passive count.
Statuses == {"open", "stuck", "doing", "done", "merged", "declined", "dropped"}
\* words: Start with no matching record and no pause observation.
Init == /\ owned = FALSE /\ status = "open" /\ paused = FALSE
\* code: packages/hobkin/src/cli/work/goals.mjs:67
\* words: Observe one contribution to the count; this does not create or run a task.
Observe == /\ owned' \in BOOLEAN /\ status' \in Statuses /\ paused' \in BOOLEAN
Next == Observe
\* words: A record counts only if it belongs to this goal and has not been discarded.
Counted == owned /\ status \notin {"declined", "dropped"}
\* words: Only a counted finished record contributes to the finished count.
Finished == Counted /\ status \in {"done", "merged"}
\* words: Only a counted running record contributes to the running count.
Working == Counted /\ status = "doing"
\* words: A paused goal always displays paused, regardless of the count contribution.
Phase == IF paused THEN "paused" ELSE IF ~Counted THEN "planning" ELSE IF Finished THEN "done" ELSE "building"
\* words: Unrelated and discarded records count for nothing; finished and running are disjoint, and pause overrides the display phase.
Safe == /\ owned \in BOOLEAN /\ status \in Statuses /\ paused \in BOOLEAN
        /\ ((~owned \/ status \in {"declined", "dropped"}) => (~Counted /\ ~Finished /\ ~Working))
        /\ (Finished => (Counted /\ ~Working))
        /\ (Working => (Counted /\ ~Finished))
        /\ (paused => Phase = "paused")
THEOREM InitialSafety == Init => Safe
BY DEF Init, Statuses, Safe, Counted, Finished, Working, Phase
THEOREM PreserveSafety == Safe /\ Next => Safe'
BY DEF Next, Observe, Statuses, Safe, Counted, Finished, Working, Phase
====
