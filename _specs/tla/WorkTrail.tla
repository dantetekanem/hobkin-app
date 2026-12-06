---- MODULE WorkTrail ----
\* models: ui/src/app/trail.ts, ui/src/app/view-store.ts
EXTENDS Naturals, TLAPS
VARIABLES places, everReturned, everMenu
\* words: History flags distinguish return and menu coverage without affecting navigation.
vars == <<places, everReturned, everMenu>>
\* words: One page is visible at launch.
Init == places = 1 /\ everReturned = FALSE /\ everMenu = FALSE
\* code: ui/src/app/view-store.ts:233
\* words: Following adds the page left and, when jumping straight under Settings, also its Settings return; at most six places survive.
Follow == /\ \E added \in {1,2}: places' = IF places + added <= 6 THEN places + added ELSE 6
          /\ UNCHANGED <<everReturned, everMenu>>
\* code: ui/src/app/view-store.ts:229
\* words: Returning to an earlier place removes the places after it.
Return == /\ \E n \in 1..5: n < places /\ places' = n
          /\ everReturned' = TRUE
          /\ UNCHANGED everMenu
\* code: ui/src/app/view-store.ts:221
\* words: Opening from the menu resets the trail to the destination.
Menu == /\ places' = 1 /\ everMenu' = TRUE
        /\ UNCHANGED everReturned
\* words: The bounded abstraction tracks ordinary contextual navigation only.
Next == Follow \/ Return \/ Menu
\* words: The displayed trail always contains the current page and at most six places.
Bounded == places \in 1..6
\* words: The trail begins at launch and follows the three transitions.
Spec == Init /\ [][Next]_vars
THEOREM InitialBound == Init => Bounded
BY SMT DEF Init, Bounded
THEOREM StepBound == Bounded /\ Next => Bounded'
BY SMT DEF Bounded, Next, Follow, Return, Menu
====
