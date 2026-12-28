---- MODULE FinishProjection ----
EXTENDS TLAPS
\* models: ui/src/features/onboarding/first-run.ts ui/src/features/onboarding/Storyteller.tsx
VARIABLES pi, account, skipped, firstChat, seen, tour
vars == <<pi, account, skipped, firstChat, seen, tour>>
\* words: Initially setup has not finished and no tour covers the chat.
Init == /\ pi = FALSE /\ account = FALSE /\ skipped = FALSE
        /\ firstChat = FALSE /\ seen = FALSE /\ tour = FALSE
\* words: The first chat opens directly. Replaying the complete story still leads to the tour.
\* code: ui/src/features/onboarding/first-run.ts:28
Observe == /\ pi' \in BOOLEAN /\ account' \in BOOLEAN /\ skipped' \in BOOLEAN
           /\ seen' = (pi' /\ (skipped' \/ account'))
           /\ firstChat' \in BOOLEAN /\ (firstChat' => seen')
           /\ tour' = (seen' /\ ~skipped' /\ ~firstChat')
Next == Observe
Spec == Init /\ [][Next]_vars
\* words: First chat and tour never overlap. An unfinished or skipped setup cannot launch a tour.
Safe == /\ pi \in BOOLEAN /\ account \in BOOLEAN /\ skipped \in BOOLEAN /\ firstChat \in BOOLEAN
        /\ seen = (pi /\ (skipped \/ account))
        /\ (firstChat => seen)
        /\ tour = (seen /\ ~skipped /\ ~firstChat)
THEOREM Initially == Init => Safe
BY DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Observe, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
