---- MODULE ReviewCoverBudget ----
\* models: shared/review/draft.ts
EXTENDS Naturals, TLAPS
VARIABLES first, second
vars == <<first, second>>
\* words: Two definitions initially have no admitted unchanged test links.
Init == first = 0 /\ second = 0
\* code: shared/review/draft.ts:479
\* words: The first definition admits another eligible test while it has room.
JoinFirst == first < 3 /\ first' = first + 1 /\ UNCHANGED second
\* code: shared/review/draft.ts:479
\* words: The second definition admits another eligible test while it has room.
JoinSecond == second < 3 /\ second' = second + 1 /\ UNCHANGED first
\* code: shared/review/draft.ts:492
\* words: Once both budgets are reached, the completed review retains its counts.
Finish == first = 3 /\ second = 3 /\ UNCHANGED vars
\* words: Each successful admission increments just one definition's count, or the completed review stays unchanged.
Next == JoinFirst \/ JoinSecond \/ Finish
\* words: Each definition has at most three links.
Bound == first \in 0..3 /\ second \in 0..3
\* words: The bounded review starts empty and only admits links.
Spec == Init /\ [][Next]_vars
\* words: The initial counts satisfy the bound.
THEOREM Initial == Init => Bound
BY SMT DEF Init, Bound
\* words: Every admission preserves the per-definition bound.
THEOREM Preservation == Bound /\ Next => Bound'
BY SMT DEF Bound, Next, JoinFirst, JoinSecond, Finish, vars
====
