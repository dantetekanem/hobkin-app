---- MODULE StoryCombinedRank ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES left, right, first
\* words: Each already rated row has binary priority, risk and size ranks.
Keys == {<<0,0,0>>, <<0,0,1>>, <<0,1,0>>, <<0,1,1>>,
         <<1,0,0>>, <<1,0,1>>, <<1,1,0>>, <<1,1,1>>}
\* words: The comparator chooses by priority, then risk, then size, preserving ties.
Before(a, b) == a[1] < b[1] \/ (a[1] = b[1] /\ (a[2] < b[2] \/ (a[2] = b[2] /\ a[3] <= b[3])))
\* words: A binary rank encodes the precedence independently of the comparator.
Rank(k) == 4*k[1] + 2*k[2] + k[3]
\* words: Start with identical ranks and the first row leading.
Init == left = <<0,0,0>> /\ right = <<0,0,0>> /\ first = 1
\* code: ui/src/features/work/review-story.ts:35
\* words: Refresh the order for any two valid rated row keys.
Observe == left' \in Keys /\ right' \in Keys /\ first' = (IF Before(left', right') THEN 1 ELSE 2)
\* words: The order changes by observing the pair.
Next == Observe
\* words: The smaller precedence rank wins, with a stable tie.
Correct == left \in Keys /\ right \in Keys /\ first = (IF Rank(left) <= Rank(right) THEN 1 ELSE 2)
vars == <<left,right,first>>
\* words: The display may refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Rank, Keys
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, Before, Rank, Keys, vars
====
