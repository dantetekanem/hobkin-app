---- MODULE StoryPositionBoundary ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES source, gone, destination, ordinal
Nav == INSTANCE StoryNavigation
Place == INSTANCE StoryPosition WITH length <- 3, cursor <- destination
\* words: The completed story has no position; otherwise use its one-based cursor.
Displayed(d) == IF d = 3 THEN 0 ELSE d + 1
\* words: Initially no row remains after the last review.
Init == Nav!Init /\ ordinal = 0
\* code: ui/src/features/work/review-story.ts:75
\* words: Observe the next position and its display together.
Observe == Nav!Observe /\ ordinal' = Displayed(destination')
\* words: The display projection can refresh.
Next == Observe
\* words: The navigation and position models agree on the next review or absence of one.
Joint == Nav!Correct /\ (IF destination = 3 THEN ordinal = 0 ELSE Place!Correct)
vars == <<source,gone,destination,ordinal>>
\* words: Refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Joint
BY DEF Init, Joint, Nav!Init, Nav!Correct, Nav!Positions, Place!Correct, Place!Lengths
THEOREM Preservation == Joint /\ [Next]_vars => Joint'
BY DEF Joint, Next, Observe, Displayed, Nav!Observe, Nav!Following, Nav!Correct, Nav!Positions, Place!Correct, Place!Lengths, vars
====
