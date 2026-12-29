---- MODULE VisitRecovery ----
\* models: ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/ConnectPanel.tsx ui/src/features/onboarding/store.ts ui/src/features/onboarding/story.ts
\* words: A hosted visit observes Pi before readiness. A provider observed before or during the account step counts once.
EXTENDS TLAPS
VARIABLES pi, account, entered, advanced, seen, retried
vars == <<pi, account, entered, advanced, seen, retried>>
Init == /\ pi = "pending" /\ account = FALSE /\ entered = FALSE
        /\ advanced = FALSE /\ seen = FALSE /\ retried = FALSE
\* code: ui/src/features/onboarding/Storyteller.tsx:212
Read == /\ pi = "pending" /\ pi' \in {"failed", "ready"}
        /\ UNCHANGED <<account, entered, advanced, seen, retried>>
\* code: ui/src/features/onboarding/Storyteller.tsx:233
Retry == /\ pi = "failed" /\ pi' = "pending" /\ retried' = TRUE
         /\ UNCHANGED <<account, entered, advanced, seen>>
\* code: ui/src/features/onboarding/ConnectPanel.tsx:52
Observe == /\ ~account /\ account' = TRUE
           /\ UNCHANGED <<pi, entered, advanced, seen, retried>>
\* code: ui/src/features/onboarding/Storyteller.tsx:670
Enter == /\ pi = "ready" /\ ~entered /\ entered' = TRUE
         /\ UNCHANGED <<pi, account, advanced, seen, retried>>
\* code: ui/src/features/onboarding/ConnectPanel.tsx:54
Advance == /\ entered /\ account /\ ~advanced /\ advanced' = TRUE
           /\ UNCHANGED <<pi, account, entered, seen, retried>>
\* code: ui/src/features/onboarding/Storyteller.tsx:1039
Done == /\ advanced /\ pi = "ready" /\ account /\ ~seen /\ seen' = TRUE
        /\ UNCHANGED <<pi, account, entered, advanced, retried>>
Next == Read \/ Retry \/ Observe \/ Enter \/ Advance \/ Done
Spec == Init /\ [][Next]_vars
Safe == /\ (entered => pi = "ready")
        /\ (advanced => entered /\ account)
        /\ (seen => advanced /\ account /\ pi = "ready")
THEOREM Initial == Init => Safe
BY DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Read, Retry, Observe, Enter, Advance, Done, vars
THEOREM Ready == Spec => []Safe
BY Initial, Step, PTL DEF Spec
====
