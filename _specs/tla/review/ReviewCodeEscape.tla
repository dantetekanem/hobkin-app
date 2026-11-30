---- MODULE ReviewCodeEscape ----
\* models: ui/src/features/review/entry.ts
EXTENDS TLC
VARIABLES origin, pending, destination
vars == <<origin, pending, destination>>
Layers == {"note", "finder", "proof", "selection"}
\* words: A code view has an origin and any combination of open layers.
Init == /\ origin \in {"graph", "code"}
        /\ pending \in SUBSET Layers
        /\ destination = "code"
\* words: Escape removes the first open layer in priority order.
First(p) == IF "note" \in p THEN "note"
            ELSE IF "finder" \in p THEN "finder"
            ELSE IF "proof" \in p THEN "proof" ELSE "selection"
\* code: ui/src/features/review/entry.ts:48
\* words: Escape stays in code while any layer is open.
Dismiss == /\ destination = "code" /\ pending # {}
           /\ pending' = pending \ {First(pending)}
           /\ UNCHANGED <<origin, destination>>
\* code: ui/src/features/review/entry.ts:52
\* words: With no layers left, Escape returns to the graph or closes the review.
Exit == /\ destination = "code" /\ pending = {}
        /\ destination' = IF origin = "graph" THEN "graph" ELSE "closed"
        /\ UNCHANGED <<origin, pending>>
\* words: A finished route can remain idle.
Idle == /\ destination # "code" /\ UNCHANGED vars
Next == Dismiss \/ Exit \/ Idle
\* words: Leaving code never strands a layer or chooses the wrong destination.
Safe == destination # "code" => /\ pending = {}
          /\ destination = IF origin = "graph" THEN "graph" ELSE "closed"
Spec == Init /\ [][Next]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe
THEOREM StepSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Dismiss, Exit, Idle, vars
====
