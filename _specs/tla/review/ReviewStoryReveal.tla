---- MODULE ReviewStoryReveal ----
\* models: ui/src/features/review/story/story.ts
EXTENDS TLC
VARIABLES revealed, fresh, prior
\* words: Two nodes and their wire form the bounded drawable universe.
Items == {"left", "right", "wire"}
\* words: The state remembers what has drawn and the latest arrival's newly drawn items.
vars == <<revealed, fresh, prior>>
\* words: Initially nothing has drawn in this projection.
Init == revealed = {} /\ fresh = {} /\ prior = {}
\* code: ui/src/features/review/story/story.ts:74
\* words: An arrival draws only items that have not already drawn.
Arrive == \E visible \in SUBSET Items:
  /\ prior' = revealed /\ fresh' = visible \ revealed /\ revealed' = revealed \cup visible
\* words: An arrival may expose any subset in the bounded graph.
Next == Arrive
\* words: Every freshly drawn item is revealed and was absent before the arrival.
Inv == /\ revealed \subseteq Items /\ prior \subseteq revealed
       /\ fresh = revealed \ prior
\* words: The reveal projection starts empty and accumulates arrivals.
Spec == Init /\ [][Next]_vars
THEOREM InitialSafe == Init => Inv
BY DEF Init, Inv, Items
THEOREM PreserveSafe == Inv /\ Next => Inv' /\ revealed \subseteq revealed'
BY DEF Inv, Next, Arrive, Items
====
