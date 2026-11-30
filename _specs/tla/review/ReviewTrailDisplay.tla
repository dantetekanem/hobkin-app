---- MODULE ReviewTrailDisplay ----
\* models: ui/src/features/review/graph/trail.ts
EXTENDS TLAPS
VARIABLES host, fallback, shown
vars == <<host, fallback, shown>>
\* words: Fixed review facts contain a host trail or not, and a fallback trail or not.
Init == host \in BOOLEAN /\ fallback \in BOOLEAN /\ shown = "pending"
\* code: ui/src/features/review/graph/trail.ts:145
\* words: A host trail takes precedence over any fallback.
Host == host /\ shown' = "host" /\ UNCHANGED <<host, fallback>>
\* code: ui/src/features/review/graph/trail.ts:156
\* words: Without a host trail, available graph evidence can be displayed.
Fallback == ~host /\ fallback /\ shown' = "fallback" /\ UNCHANGED <<host, fallback>>
\* code: ui/src/features/review/graph/trail.ts:170
\* words: Without either source, display a reason instead of inventing a trail.
None == ~host /\ ~fallback /\ shown' = "reason" /\ UNCHANGED <<host, fallback>>
\* words: The display selects exactly the available source.
Next == Host \/ Fallback \/ None
Safe == /\ host \in BOOLEAN /\ fallback \in BOOLEAN
        /\ shown \in {"pending", "host", "fallback", "reason"}
        /\ (shown = "host" => host)
        /\ (shown = "fallback" => ~host /\ fallback)
        /\ (shown = "reason" => ~host /\ ~fallback)
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Host, Fallback, None
====
