---- MODULE RevisionRouting ----
EXTENDS TLAPS
\* models: ui/src/features/canvas-panel/live-frame.ts

VARIABLES ready, pending, route

\* words: Initially no runtime has acknowledged readiness and no revision has been routed.
Init == ready = FALSE /\ pending = FALSE /\ route = "none"

\* code: ui/src/features/canvas-panel/live-frame.ts:75
\* words: Observe the readiness of the shown frame and whether a newer frame is loading behind it.
Observe ==
    /\ ready' \in BOOLEAN
    /\ pending' \in BOOLEAN
    /\ route' = "none"

\* code: ui/src/features/canvas-panel/live-frame.ts:96
\* words: Route a revision using the current frame observation, without modeling the resulting frame lifecycle.
Revise ==
    /\ route' = IF ready /\ ~pending THEN "post" ELSE "fresh"
    /\ UNCHANGED <<ready, pending>>

\* words: The environment may change the observation or a revision may arrive.
Next == Observe \/ Revise

\* words: A posted revision requires readiness and no pending frame, and a fresh revision requires the opposite.
Safe == /\ (route = "post" => ready /\ ~pending)
        /\ (route = "fresh" => ~ready \/ pending)

\* words: Initial observations cannot violate routing safety.
THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Safe

\* words: Observations and routing preserve safety.
THEOREM StepSafe == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Observe, Revise
====
