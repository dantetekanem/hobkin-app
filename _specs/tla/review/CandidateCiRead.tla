---- MODULE CandidateCiRead ----
\* models: shared/review/ci.ts, shared/review/status.ts, packages/change-review/src/hosted-checks.ts, packages/change-review/src/ci-receipts.ts, host/src/review/assessment.ts
\* words: Advisory CI snapshots keep consistent counts, strict per-file receipts gate ci-passed credit, reapplying non-passing checks revokes credit, and stale out-of-order successes cannot clear an observed failure.
EXTENDS Naturals, TLAPS
VARIABLES fresh, total, running, failures, view, strictReceipt, sawFailure, ciCredit, revoked, rejectedStale, runGen
\* words: Complete modeled advisory CI status, receipt credit, revocation, and monotonic failure-guard state.
vars == <<fresh, total, running, failures, view, strictReceipt, sawFailure, ciCredit, revoked, rejectedStale, runGen>>

\* words: Allowed advisory CI status projections.
Views == {"unavailable", "stale", "passed", "pending", "failed"}
\* words: Allowed hosted CI proof credit values.
Credits == {"unknown", "ci-passed"}

\* words: Counters stay bounded at two and all status, credit, and guard fields stay in their domains.
TypeOK == /\ fresh \in BOOLEAN
          /\ total \in 0..2
          /\ running \in 0..total
          /\ failures \in 0..total
          /\ view \in Views
          /\ strictReceipt \in BOOLEAN
          /\ sawFailure \in BOOLEAN
          /\ ciCredit \in Credits
          /\ revoked \in BOOLEAN
          /\ rejectedStale \in BOOLEAN
          /\ runGen \in 0..1

\* words: There is no verified CI response or CI credit yet.
Init == /\ fresh = FALSE /\ total = 0 /\ running = 0 /\ failures = 0 /\ view = "unavailable"
        /\ strictReceipt = FALSE /\ sawFailure = FALSE /\ ciCredit = "unknown"
        /\ revoked = FALSE /\ rejectedStale = FALSE /\ runGen = 0

\* code: shared/review/ci.ts:18
\* words: A reply for a different candidate clears the counts, shows stale, and grants no CI credit.
Stale == /\ ciCredit = "unknown"
         /\ fresh' = FALSE /\ total' = 0 /\ running' = 0 /\ failures' = 0 /\ view' = "stale"
         /\ strictReceipt' = FALSE /\ ciCredit' = "unknown"
         /\ UNCHANGED <<sawFailure, revoked, rejectedStale, runGen>>

\* code: shared/review/ci.ts:25
\* words: A missing or inconsistent response supplies no usable result or CI credit.
Malformed == /\ ciCredit = "unknown"
             /\ fresh' \in BOOLEAN /\ total' = 0 /\ running' = 0 /\ failures' = 0 /\ view' = "unavailable"
             /\ strictReceipt' = FALSE /\ ciCredit' = "unknown"
             /\ UNCHANGED <<sawFailure, revoked, rejectedStale, runGen>>

\* code: shared/review/ci.ts:27
\* words: A pending result has no failures and either no checks yet or at least one running; it never grants CI credit or clears a prior failure.
Pending == /\ ciCredit = "unknown" /\ ~sawFailure
           /\ fresh' = TRUE /\ total' \in 0..2 /\ running' \in 0..total' /\ (total' = 0 \/ running' > 0)
           /\ failures' = 0 /\ view' = "pending"
           /\ strictReceipt' = FALSE /\ ciCredit' = "unknown"
           /\ UNCHANGED <<sawFailure, revoked, rejectedStale, runGen>>

\* code: packages/change-review/src/hosted-checks.ts:233
\* words: A settled passing snapshot with no prior failure grants ci-passed only when a strict verified receipt for a linked test exists at head.
Passed == /\ ~sawFailure
          /\ fresh' = TRUE /\ total' \in 1..2 /\ running' = 0 /\ failures' = 0 /\ view' = "passed"
          /\ strictReceipt' \in BOOLEAN
          /\ ciCredit' = IF strictReceipt' THEN "ci-passed" ELSE "unknown"
          /\ UNCHANGED <<sawFailure, revoked, rejectedStale, runGen>>

\* code: shared/review/ci.ts:28
\* words: A reported failure for the exact candidate records sawFailure and leaves CI credit unknown.
Failed == /\ ciCredit = "unknown"
          /\ fresh' = TRUE /\ total' \in 1..2 /\ failures' \in 1..total' /\ running' \in 0..total' /\ view' = "failed"
          /\ strictReceipt' = FALSE /\ sawFailure' = TRUE /\ ciCredit' = "unknown"
          /\ UNCHANGED <<revoked, rejectedStale, runGen>>

\* code: packages/change-review/src/hosted-checks.ts:219
\* words: Reapplying a failure, pending, or stale observation revokes existing ci-passed credit back to unknown.
Revoke == /\ ciCredit = "ci-passed"
          /\ ciCredit' = "unknown"
          /\ strictReceipt' = FALSE
          /\ revoked' = TRUE
          /\ \/ /\ fresh' = TRUE /\ total' \in 1..2 /\ failures' \in 1..total' /\ running' \in 0..total' /\ view' = "failed" /\ sawFailure' = TRUE
             \/ /\ fresh' = TRUE /\ total' \in 0..2 /\ running' \in 0..total' /\ (total' = 0 \/ running' > 0) /\ failures' = 0 /\ view' = "pending" /\ sawFailure' = sawFailure
             \/ /\ fresh' = FALSE /\ total' = 0 /\ running' = 0 /\ failures' = 0 /\ view' = "stale" /\ sawFailure' = sawFailure
          /\ UNCHANGED <<rejectedStale, runGen>>

\* code: packages/change-review/src/hosted-checks.ts:74
\* words: An out-of-order stale success arriving after a failure is rejected without clearing sawFailure or granting CI credit.
StaleSuccess == /\ sawFailure /\ ~rejectedStale
                /\ rejectedStale' = TRUE
                /\ UNCHANGED <<fresh, total, running, failures, view, strictReceipt, sawFailure, ciCredit, revoked, runGen>>

\* code: host/src/review/assessment.ts:1274
\* words: Only a strictly newer completed rerun clears sawFailure and may grant ci-passed if it carries a strict receipt.
NewerPass == /\ sawFailure /\ runGen < 1
             /\ fresh' = TRUE /\ total' \in 1..2 /\ running' = 0 /\ failures' = 0 /\ view' = "passed"
             /\ strictReceipt' \in BOOLEAN
             /\ sawFailure' = FALSE
             /\ ciCredit' = IF strictReceipt' THEN "ci-passed" ELSE "unknown"
             /\ runGen' = runGen + 1
             /\ UNCHANGED <<revoked, rejectedStale>>

\* words: Fresh CI observations, revocations, stale-success rejections, and newer completed reruns update the candidate CI state.
Next == Stale \/ Malformed \/ Pending \/ Passed \/ Failed \/ Revoke \/ StaleSuccess \/ NewerPass

\* words: Allow any sequence of modeled CI observations and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: The UI must not show a pass for stale, absent, running, or failing checks.
PassNeedsCurrentEvidence == view = "passed" => (fresh /\ total > 0 /\ running = 0 /\ failures = 0)

\* words: CI credit is ci-passed only when the snapshot is fresh, passed, backed by a strict receipt, and unblocked by failure.
CreditRequiresStrictPass == ciCredit = "ci-passed" => (fresh /\ view = "passed" /\ strictReceipt /\ ~sawFailure)

\* words: An observed failure always prevents ci-passed credit until a genuinely newer completed rerun supersedes it.
FailureBlocksCredit == sawFailure => ciCredit = "unknown"

\* words: Full inductive invariant combining types, advisory pass consistency, and strict CI credit safety.
Inv == TypeOK /\ PassNeedsCurrentEvidence /\ CreditRequiresStrictPass

LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Views, Credits

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Stale
  BY <1>1 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Stale, Views, Credits
<1>2. CASE Malformed
  BY <1>2 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Malformed, Views, Credits
<1>3. CASE Pending
  BY <1>3 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Pending, Views, Credits
<1>4. CASE Passed
  BY <1>4 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Passed, Views, Credits
<1>5. CASE Failed
  BY <1>5 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Failed, Views, Credits
<1>6. CASE Revoke
  BY <1>6 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, Revoke, Views, Credits
<1>7. CASE StaleSuccess
  BY <1>7 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, StaleSuccess
<1>8. CASE NewerPass
  BY <1>8 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, NewerPass, Views, Credits
<1>9. CASE UNCHANGED vars
  BY <1>9 DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, vars
<1>10. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

THEOREM AlwaysSafe == Spec => [](PassNeedsCurrentEvidence /\ CreditRequiresStrictPass /\ FailureBlocksCredit)
<1>1. Inv => (PassNeedsCurrentEvidence /\ CreditRequiresStrictPass /\ FailureBlocksCredit)
  BY DEF Inv, TypeOK, PassNeedsCurrentEvidence, CreditRequiresStrictPass, FailureBlocksCredit, Credits
<1>2. QED
  BY AlwaysInv, <1>1, PTL
====
