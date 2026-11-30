---- MODULE ReviewCoverBudget ----
\* models: shared/review/draft.ts
EXTENDS Naturals, TLAPS
VARIABLES first, second, unique
vars == <<first, second, unique>>
\* words: Two tracked definitions start empty; other definitions may already have admitted tests.
Init == first = 0 /\ second = 0 /\ unique \in 0..12
\* code: shared/review/draft.ts:466
\* words: A new test needs room in the review and in the first definition.
NewFirst == first < 3 /\ unique < 12 /\ first' = first + 1 /\ unique' = unique + 1 /\ UNCHANGED second
\* code: shared/review/draft.ts:466
\* words: A new test needs room in the review and in the second definition.
NewSecond == second < 3 /\ unique < 12 /\ second' = second + 1 /\ unique' = unique + 1 /\ UNCHANGED first
\* code: shared/review/draft.ts:478
\* words: A known test can link to the first definition without making another node.
ReuseFirst == first < 3 /\ unique > 0 /\ first' = first + 1 /\ UNCHANGED <<second, unique>>
\* code: shared/review/draft.ts:478
\* words: A known test can link to the second definition without making another node.
ReuseSecond == second < 3 /\ unique > 0 /\ second' = second + 1 /\ UNCHANGED <<first, unique>>
\* code: shared/review/draft.ts:466
\* words: Another definition may admit a new test while the review has room.
Other == unique < 12 /\ unique' = unique + 1 /\ UNCHANGED <<first, second>>
\* code: shared/review/draft.ts:492
\* words: The review may finish without using every available slot.
Finish == UNCHANGED vars
\* words: The model allows successful admissions, reuse, and completion.
Next == NewFirst \/ NewSecond \/ ReuseFirst \/ ReuseSecond \/ Other \/ Finish
\* words: Each tracked definition has at most three links and the review at most twelve distinct nodes.
Bound == first \in 0..3 /\ second \in 0..3 /\ unique \in 0..12
\* words: The bounded review permits only the named updates.
Spec == Init /\ [][Next]_vars
\* words: The initial counts satisfy both bounds.
THEOREM Initial == Init => Bound
BY SMT DEF Init, Bound
\* words: Every admission preserves both limits simultaneously.
THEOREM Preservation == Bound /\ Next => Bound'
BY SMT DEF Bound, Next, NewFirst, NewSecond, ReuseFirst, ReuseSecond, Other, Finish, vars
====
