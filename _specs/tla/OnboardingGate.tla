---- MODULE OnboardingGate ----
EXTENDS TLAPS
\* models: ui/src/features/onboarding/story.ts
VARIABLES pi, account, skipped
vars == <<pi, account, skipped>>

\* words: No readiness has been observed on a new setup.
Init == pi = FALSE /\ account = FALSE /\ skipped = FALSE

\* code: ui/src/features/onboarding/story.ts:647
\* words: A fresh observation changes readiness before the story ends.
Observe == /\ ~skipped
           /\ pi' \in BOOLEAN
           /\ account' \in BOOLEAN
           /\ UNCHANGED skipped

\* code: ui/src/features/onboarding/story.ts:859
\* words: Skipping ends the story only with both prerequisites observed.
Skip == /\ ~skipped /\ pi /\ account
        /\ skipped' = TRUE
        /\ UNCHANGED <<pi, account>>

\* words: Observations and skipping are atomic; readiness is frozen at exit.
Next == Observe \/ Skip
Spec == Init /\ [][Next]_vars

\* words: A skipped setup records readiness at the moment it ended.
Safe == skipped => pi /\ account
THEOREM Init => Safe
BY DEF Init, Safe
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Observe, Skip, vars
====
