---- MODULE StoryPairOrder ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES differing, first
\* words: A pair differs first at rating, priority, safety, size, or list position.
Places == 1..5
\* words: The first row has a worse rank at the chosen place, except for the stable tie break.
Left(i, p) == IF i = p /\ p < 5 THEN 1 ELSE 0
\* words: The second row loses only on the original list position.
Right(i, p) == IF i = 5 THEN 1 ELSE 0
\* words: Prefer the row with the smaller first differing rank.
Winner(p) == IF Left(p, p) < Right(p, p) THEN 1 ELSE 2
\* words: Start on the stable tie case.
Init == differing = 5 /\ first = 1
\* code: ui/src/features/work/review-story.ts:35
\* words: Recalculate the displayed order for one pair of independent rows.
Observe == differing' \in Places /\ first' = Winner(differing')
\* words: The order changes only by observing a pair.
Next == Observe
\* words: A better rating, priority, safety or size wins; an exact tie retains original order.
Correct == differing \in Places /\ first = (IF differing = 5 THEN 1 ELSE 2)
vars == <<differing, first>>
\* words: The pair projection may refresh or remain unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Places
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, Winner, Left, Right, Places, vars
====
