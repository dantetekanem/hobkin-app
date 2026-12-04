---- MODULE StoryMembership ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES kind, failedMerge, included
\* words: Every rendered row has one of four review states.
Kinds == {"ready", "reviewing", "waits", "failed"}
\* words: Only waiting review rows without a failed merge belong in the offer.
Eligible(k, m) == ~m /\ k \in {"ready", "reviewing", "waits"}
\* words: Start with an excluded failed row.
Init == kind = "failed" /\ failedMerge = FALSE /\ included = FALSE
\* code: ui/src/features/work/review-story.ts:18
\* words: Refresh the projection from one rendered row.
Observe == kind' \in Kinds /\ failedMerge' \in BOOLEAN /\ included' = Eligible(kind', failedMerge')
\* words: The displayed membership follows the input row.
Next == Observe
\* words: Neither a failed review nor a failed merge is counted, and all other rendered rows are counted.
Correct == kind \in Kinds /\ failedMerge \in BOOLEAN /\ included = (~failedMerge /\ kind # "failed")
vars == <<kind, failedMerge, included>>
\* words: A row projection may refresh or remain unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Kinds
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, Eligible, Kinds, vars
====
