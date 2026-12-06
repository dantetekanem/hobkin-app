---- MODULE CandidateCiRead ----
\* models: shared/review/ci.ts, shared/review/status.ts, packages/change-review/src/hosted-checks.ts, packages/change-review/src/ci-receipts.ts, host/src/review/assessment.ts
\* words: Advisory CI results are meaningful only for the candidate they name and internally consistent counts.
EXTENDS Naturals
VARIABLES fresh, total, running, failures, view
\* words: These values form the complete modeled state.
vars == <<fresh, total, running, failures, view>>

\* words: There is no verified CI response yet.
Init == fresh=FALSE /\ total=0 /\ running=0 /\ failures=0 /\ view="unavailable"

\* words: A reply for a different candidate clears the counts and shows stale.
\* code: shared/review/ci.ts:18
Stale == fresh'=FALSE /\ total'=0 /\ running'=0 /\ failures'=0 /\ view'="stale"

\* words: A missing or inconsistent response supplies no usable result.
\* code: shared/review/ci.ts:25
Malformed == fresh' \in BOOLEAN /\ total'=0 /\ running'=0 /\ failures'=0 /\ view'="unavailable"

\* words: A passing response needs at least one check, none running, and no named failures.
\* code: shared/review/ci.ts:26
Passed == fresh'=TRUE /\ total' \in 1..2 /\ running'=0 /\ failures'=0 /\ view'="passed"

\* words: A pending result has no failures and either no checks yet or at least one still running.
\* code: shared/review/ci.ts:27
Pending == fresh'=TRUE /\ total' \in 0..2 /\ running' \in 0..total' /\ (total'=0 \/ running'>0) /\ failures'=0 /\ view'="pending"

\* words: A reported failure for the exact candidate has at least one named failing check.
\* code: shared/review/ci.ts:28
Failed == fresh'=TRUE /\ total' \in 1..2 /\ failures' \in 1..total' /\ running' \in 0..total' /\ view'="failed"

\* words: A fresh observation replaces the advisory projection.
Next == Stale \/ Malformed \/ Passed \/ Pending \/ Failed

\* words: Counters are bounded at two and the advisory status belongs to the public type.
TypeOK == fresh \in BOOLEAN /\ total \in 0..2 /\ running \in 0..total /\ failures \in 0..total /\ view \in {"unavailable","stale","passed","pending","failed"}

\* words: The UI must not show a pass for stale, absent, running, or failing checks.
PassNeedsCurrentEvidence == view="passed" => (fresh /\ total>0 /\ running=0 /\ failures=0)
====
