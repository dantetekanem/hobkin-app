---- MODULE ReviewZoneFold ----
\* models: ui/src/features/review/graph/focus.ts
EXTENDS TLAPS
VARIABLES subject, testCard, way
vars == <<subject, testCard, way>>
\* words: One subject, its test card and its way in are visible.
Init == subject = "drawn" /\ testCard = "drawn" /\ way = "drawn"
\* code: ui/src/features/review/graph/focus.ts:258
\* words: Folding the subject zone groups the test with it and puts its way in on a separate card.
Fold == subject' = "parts" /\ testCard' = "parts" /\ way' = "context"
\* code: ui/src/features/review/graph/focus.ts:258
\* words: Opening the zone restores the individual cards.
Open == subject' = "drawn" /\ testCard' = "drawn" /\ way' = "drawn"
\* code: ui/src/features/review/graph/focus.ts:262
\* words: Folding a test-only zone does not fold its subject or test card independently.
TestOnly == UNCHANGED vars
\* words: The bounded explicit zone fold may be toggled or a test-only fold requested.
Next == Fold \/ Open \/ TestOnly
\* words: A folded test belongs to its subject and the way in is never in that group.
Safe == \/ /\ subject = "drawn" /\ testCard = "drawn" /\ way = "drawn"
        \/ /\ subject = "parts" /\ testCard = "parts" /\ way = "context"
\* words: All explicit fold operations preserve the visible or grouped projection.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Fold, Open, TestOnly, vars
====
