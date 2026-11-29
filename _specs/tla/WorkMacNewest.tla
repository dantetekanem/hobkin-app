---- MODULE WorkMacNewest ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/agent-activity/newest.ts
VARIABLES total, drawn
vars == <<total, drawn>>
\* words: The held transcript starts with a bounded drawing budget.
Init == /\ total = 41 /\ drawn = 40
\* words: Count of held rows that are displayed.
Shown == IF total <= drawn THEN total ELSE drawn
\* words: Count of held rows preceding the shown suffix.
Earlier == total - Shown
\* code: ui/src/features/agent-activity/newest.ts:16
\* words: A press expands the budget up to the held total.
More == /\ drawn < total
        /\ drawn' = IF drawn + 40 <= total THEN drawn + 40 ELSE total
        /\ UNCHANGED total
\* code: ui/src/features/agent-activity/newest.ts:13
\* words: A new row arrives without changing the drawing budget.
Append == /\ total < 43 /\ total' = total + 1 /\ UNCHANGED drawn
Next == More \/ Append
Spec == Init /\ [][Next]_vars
\* words: The held suffix and preceding count partition the transcript.
Safe == /\ drawn \in Nat /\ total \in Nat /\ drawn <= total /\ Shown = drawn /\ Earlier + Shown = total
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Shown, Earlier
THEOREM StepSafety == Safe /\ Next => Safe'
<1>1. ASSUME Safe, More PROVE Safe'
  BY SMT DEF Safe, More, Shown, Earlier
<1>2. ASSUME Safe, Append PROVE Safe'
  BY SMT DEF Safe, Append, Shown, Earlier
<1> QED BY <1>1, <1>2 DEF Next
====
