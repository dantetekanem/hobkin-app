---- MODULE ShortReportDeletion ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/short-reports.mjs, packages/hobkin/src/cli/reports.mjs
VARIABLES phase, deleted, short

\* words: One already eligible report starts without a summary.
Init == phase = "fresh" /\ deleted = FALSE /\ short = FALSE

\* code: packages/hobkin/src/cli/short-reports.mjs:157
\* words: Consider the report once and start its background request.
Ask == /\ phase = "fresh" /\ ~deleted
       /\ phase' = "pending" /\ UNCHANGED <<deleted, short>>

\* code: packages/hobkin/src/cli/short-reports.mjs:185
\* words: A valid answer saves only if the report has not been deleted.
Accept == /\ phase = "pending" /\ ~deleted
          /\ phase' = "done" /\ short' = TRUE /\ UNCHANGED deleted

\* code: packages/hobkin/src/cli/short-reports.mjs:182
\* words: Failure or deletion finishes the attempt without saving.
Discard == /\ phase = "pending" /\ phase' = "done"
           /\ UNCHANGED <<deleted, short>>

\* code: packages/hobkin/src/cli/reports.mjs:275
\* words: Deletion removes the summary and records a tombstone.
Delete == /\ ~deleted /\ deleted' = TRUE /\ short' = FALSE /\ UNCHANGED phase

\* words: The single-process request and deletion may interleave.
Next == Ask \/ Accept \/ Discard \/ Delete

\* words: A deleted report has no stored summary.
Safe == deleted => ~short

THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe

THEOREM Preserved == Safe /\ Next => Safe'
BY DEF Safe, Next, Ask, Accept, Discard, Delete
====
