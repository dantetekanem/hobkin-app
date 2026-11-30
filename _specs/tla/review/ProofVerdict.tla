---------------- MODULE ProofVerdict ----------------
\* models: packages/hobkin/src/cli/proof/tlaps.mjs, packages/hobkin/src/cli/proof/check.mjs
VARIABLES strict, zero, obligations, verdict

\* words: A result contains the strict invocation, successful exit, obligation summary and proof verdict.
vars == <<strict, zero, obligations, verdict>>

\* words: The finite obligation abstraction distinguishes empty, all proved and incomplete sets.
Summaries == {"empty", "proved", "incomplete"}

\* words: A fresh result has no proof evidence.
Init == /\ strict = FALSE /\ zero = FALSE
        /\ obligations = "empty" /\ verdict = FALSE

\* words: The parser receives the final exit and obligation statuses and admits only a complete strict proof.
\* code: packages/hobkin/src/cli/proof/tlaps.mjs:131
Receive == /\ strict' \in BOOLEAN /\ zero' \in BOOLEAN
           /\ obligations' \in Summaries
           /\ verdict' = (strict' /\ zero' /\ obligations' = "proved")

\* words: A positive aggregate verdict requires all three pieces of evidence.
Safety == verdict => (strict /\ zero /\ obligations = "proved")

\* words: A result can be received or remain unchanged.
Next == Receive

\* words: Every reachable result obeys the strict proof gate.
Spec == Init /\ [][Next]_vars

THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety

THEOREM ReceiveSafety == Receive => Safety'
BY DEF Receive, Safety

THEOREM StutterSafety == Safety /\ UNCHANGED vars => Safety'
BY DEF Safety, vars
======================================================
