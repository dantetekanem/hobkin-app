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
Bounds(t, d) == /\ d \in Nat /\ t \in Nat /\ d <= t
Safe == Bounds(total, drawn)
THEOREM Partition == Safe => Shown = drawn /\ Earlier + Shown = total
BY SMT DEF Safe, Bounds, Shown, Earlier
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Bounds
THEOREM StepSafety == Safe /\ Next => Safe'
<1>1. ASSUME Safe, More PROVE Safe'
  BY SMT, Safe, More DEF Safe, More, Bounds
<1>2. ASSUME Safe, Append PROVE Safe'
  BY SMT, Safe, Append DEF Safe, Append, Bounds
<1> QED BY <1>1, <1>2 DEF Next
====
