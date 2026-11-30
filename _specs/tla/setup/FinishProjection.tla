---- MODULE FinishProjection ----
EXTENDS TLAPS
\* models: ui/src/features/onboarding/first-run.ts
VARIABLES pi, account, skipped, seen, tour
vars == <<pi, account, skipped, seen, tour>>
\* words: Initially the setup has not finished and no tour follows.
Init == /\ pi = FALSE /\ account = FALSE /\ skipped = FALSE
        /\ seen = FALSE /\ tour = FALSE
\* words: A finished setup marks readiness at its exit and only a completed story starts a tour.
\* code: ui/src/features/onboarding/first-run.ts:28
Observe == /\ pi' \in BOOLEAN /\ account' \in BOOLEAN /\ skipped' \in BOOLEAN
           /\ seen' = (pi' /\ (skipped' \/ account'))
           /\ tour' = (seen' /\ ~skipped')
\* words: The passive projection may observe any bounded exit combination.
Next == Observe
Spec == Init /\ [][Next]_vars
\* words: A finished mark requires Pi, and a tour requires an account and a non-skipped exit.
Safe == /\ pi \in BOOLEAN /\ account \in BOOLEAN /\ skipped \in BOOLEAN
        /\ seen = (pi /\ (skipped \/ account))
        /\ tour = (seen /\ ~skipped)
THEOREM Init => Safe
BY DEF Init, Safe
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Observe, vars
====
