---- MODULE StackAdmission ----
EXTENDS TLAPS
\* models: host/src/review/seat.ts, host/src/review/stack.ts
VARIABLES merged, landed, folder, result

\* words: The review status and landing receipt are initially unmerged; no request has been evaluated.
Init == /\ merged = FALSE /\ landed = FALSE /\ folder = TRUE /\ result = "idle"
\* code: host/src/review/seat.ts:433
\* words: Either recorded merge signal is sufficient to classify the change as merged.
RecordedMerge == merged \/ landed
\* code: host/src/review/stack.ts:94
\* words: A new start is admitted only with no recorded merge and a repository folder.
Decision == IF RecordedMerge THEN "merged" ELSE IF ~folder THEN "missing" ELSE "start"
\* words: Refresh represents a new local snapshot, not a remote freshness guarantee.
Refresh == /\ merged' \in BOOLEAN /\ landed' \in BOOLEAN /\ folder' \in BOOLEAN /\ result' = "idle"
\* words: A new request evaluates the current recorded facts; reuse of an existing agent is outside this gate.
Ask == /\ result' = Decision /\ UNCHANGED <<merged, landed, folder>>
Next == Refresh \/ Ask
\* words: Any recorded admission agrees with its snapshot and cannot start for a recorded merge or missing folder.
Safety == /\ merged \in BOOLEAN /\ landed \in BOOLEAN /\ folder \in BOOLEAN
          /\ result \in {"idle", Decision}
          /\ (result = "start" => ~RecordedMerge /\ folder)
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Decision, RecordedMerge
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Next, Refresh, Ask, Safety, Decision, RecordedMerge
\* words: Either review or receipt evidence of a merge vetoes a new start, even if the row offers the action.
THEOREM MergeVeto == RecordedMerge => Decision = "merged"
BY SMT DEF Decision
====
