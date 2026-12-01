---- MODULE StoryOffer ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES count, offered
\* words: The boundary counts represent below, at and above ten waiting rows.
Counts == {9, 10, 11}
\* words: The projection starts just below the threshold.
Init == count = 9 /\ offered = FALSE
\* code: ui/src/features/work/review-story.ts:24
\* words: A refreshed waiting list determines whether to offer the story.
Observe == count' \in Counts /\ offered' = (count' >= 10)
\* words: The offer follows the current list.
Next == Observe
\* words: The projection tracks the threshold exactly.
Correct == count \in Counts /\ offered = (count >= 10)
vars == <<count, offered>>
\* words: The projection may refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Counts
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, vars
====
