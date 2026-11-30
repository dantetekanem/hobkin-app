---- MODULE TourNavigation ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/tour/flow.ts, ui/src/features/tour/keys.ts
VARIABLES at, ended
vars == <<at, ended>>
\* words: The bounded tour starts at its first stop.
Init == at = 0 /\ ended = "none"
\* words: Next moves forward, or finishes at the last stop.
\* code: ui/src/features/tour/flow.ts:27
Forward == /\ ended = "none"
           /\ IF at = 1 THEN /\ ended' = "done" /\ UNCHANGED at
                         ELSE /\ at' = 1 /\ UNCHANGED ended
\* words: Back moves to the first stop.
\* code: ui/src/features/tour/flow.ts:32
Back == ended = "none" /\ at = 1 /\ at' = 0 /\ UNCHANGED ended
\* words: Escape ends the tour at its current stop.
\* code: ui/src/features/tour/flow.ts:34
Leave == ended = "none" /\ ended' = "left" /\ UNCHANGED at
Next == Forward \/ Back \/ Leave
Spec == Init /\ [][Next]_vars
\* words: The tour stays in its bounds and a completed tour ends at the last stop.
Safe == /\ at \in 0..1 /\ ended \in {"none", "done", "left"}
        /\ (ended = "done" => at = 1)
THEOREM Init => Safe
BY DEF Init, Safe
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Forward, Back, Leave, vars
====
