---- MODULE StoryPosition ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES length, cursor, ordinal
\* words: A nonempty story of up to three reviews.
Lengths == 1..3
\* words: Start on the first review of a one-row story.
Init == length = 1 /\ cursor = 0 /\ ordinal = 1
\* code: ui/src/features/work/review-story.ts:75
\* words: Project the displayed one-based position from a valid zero-based cursor.
Observe == /\ length' \in Lengths /\ cursor' \in 0..(length' - 1)
           /\ ordinal' = cursor' + 1
\* words: Refresh the displayed position.
Next == Observe
\* words: The displayed position is within the story and is exactly one more than the cursor.
Correct == /\ length \in Lengths /\ cursor \in 0..(length - 1)
           /\ ordinal \in 1..length /\ ordinal = cursor + 1
vars == <<length, cursor, ordinal>>
\* words: The projection may refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Lengths
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, Lengths, vars
====
