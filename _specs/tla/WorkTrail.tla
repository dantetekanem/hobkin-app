---- MODULE WorkTrail ----
\* models: ui/src/app/trail.ts, ui/src/app/view-store.ts
EXTENDS Naturals, TLAPS
VARIABLE places
\* words: One page is visible at launch.
Init == places = 1
\* code: ui/src/app/view-store.ts:228
\* words: Following an ordinary link adds a place, dropping the oldest at capacity.
Follow == places' = IF places < 6 THEN places + 1 ELSE 6
\* code: ui/src/app/view-store.ts:243
\* words: Returning to an earlier place removes the places after it.
Return == \E n \in 1..5: n < places /\ places' = n
\* code: ui/src/app/view-store.ts:214
\* words: Opening from the menu resets the trail to the destination.
Menu == places' = 1
\* words: The bounded abstraction tracks ordinary contextual navigation only.
Next == Follow \/ Return \/ Menu
\* words: The displayed trail always contains the current page and at most six places.
Bounded == places \in 1..6
\* words: The trail begins at launch and follows the three transitions.
Spec == Init /\ [][Next]_places
THEOREM InitialBound == Init => Bounded
BY SMT DEF Init, Bounded
THEOREM StepBound == Bounded /\ Next => Bounded'
BY SMT DEF Bounded, Next, Follow, Return, Menu
====
