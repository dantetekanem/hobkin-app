---- MODULE ReviewWireBudget ----
\* models: ui/src/features/review/graph/focus.ts
EXTENDS Naturals, TLAPS
VARIABLES kept, fromDrawn, toDrawn, same, picked
vars == <<kept, fromDrawn, toDrawn, same, picked>>
\* words: A bounded wire selection starts without any admitted wires or current candidate.
Init == kept = 0 /\ fromDrawn = FALSE /\ toDrawn = FALSE /\ same = FALSE /\ picked = FALSE
\* words: A candidate is eligible only when it joins distinct drawn cards.
Eligible(f, t, s) == f /\ t /\ ~s
\* code: ui/src/features/review/graph/focus.ts:487
\* code: ui/src/features/review/graph/focus.ts:503
\* words: Consider one already deduplicated candidate and admit it only if eligible and there is room.
Consider == /\ fromDrawn' \in BOOLEAN /\ toDrawn' \in BOOLEAN /\ same' \in BOOLEAN
            /\ picked' = (Eligible(fromDrawn', toDrawn', same') /\ kept < 120)
            /\ kept' = (IF picked' THEN kept + 1 ELSE kept)
\* words: Recompute the wire selection from an empty budget.
Reset == kept' = 0 /\ picked' = FALSE /\ UNCHANGED <<fromDrawn, toDrawn, same>>
Next == Consider \/ Reset
\* words: The count never exceeds 120 and any admitted candidate has two distinct drawn ends.
Safe == /\ kept \in 0..120 /\ fromDrawn \in BOOLEAN /\ toDrawn \in BOOLEAN /\ same \in BOOLEAN /\ picked \in BOOLEAN
        /\ (picked => Eligible(fromDrawn, toDrawn, same))
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Consider, Reset, Eligible
====
