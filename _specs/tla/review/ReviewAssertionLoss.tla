---- MODULE ReviewAssertionLoss ----
\* models: packages/change-review/src/node-tests.ts
EXTENDS Naturals, TLAPS
VARIABLES removed, added, loss
vars == <<removed, added, loss>>
\* words: A bounded edited test starts with no counted lines and no reported loss.
Init == removed = 0 /\ added = 0 /\ loss = 4
\* code: packages/change-review/src/node-tests.ts:116
\* words: Count a removed assertion belonging to an edited test.
Remove == loss = 4 /\ removed < 3 /\ removed' = removed + 1 /\ UNCHANGED <<added, loss>>
\* code: packages/change-review/src/node-tests.ts:120
\* words: Count an added assertion in the edited test.
Add == loss = 4 /\ added < 3 /\ added' = added + 1 /\ UNCHANGED <<removed, loss>>
\* code: packages/change-review/src/node-tests.ts:116
\* words: Ignore a removed assertion belonging to a wholly removed test.
Skip == loss = 4 /\ UNCHANGED vars
\* code: packages/change-review/src/node-tests.ts:125
\* words: Report a positive difference, otherwise no loss.
Report == loss = 4 /\ loss' = (IF removed > added THEN removed - added ELSE 0) /\ UNCHANGED <<removed, added>>
\* words: Once reported, retain that result.
Finish == loss # 4 /\ UNCHANGED vars
Next == Remove \/ Add \/ Skip \/ Report \/ Finish
Safe == /\ removed \in 0..3 /\ added \in 0..3
        /\ loss \in 0..4
        /\ (loss # 4 => loss = (IF removed > added THEN removed - added ELSE 0))
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Remove, Add, Skip, Report, Finish, vars
====
