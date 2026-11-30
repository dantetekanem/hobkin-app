---- MODULE DailyBudget ----
EXTENDS Integers, TLAPS
\* models: ui/src/features/settings/rules.ts
VARIABLE budget

\* words: Units are ten million tokens; the initial budget is one hundred million.
Init == budget = 10

\* words: The next step saturates at either end of the permitted range.
Clamp(n) == IF n < 1 THEN 1 ELSE IF n > 20 THEN 20 ELSE n

\* code: ui/src/features/settings/rules.ts:17
\* words: A keyboard step moves the budget by one unit or leaves it at the boundary.
Step(d) == budget' = Clamp(budget + d)

\* code: ui/src/features/settings/SettingsScreen.tsx:459
\* words: Dragging chooses a rounded budget unit and clamps it to the permitted range.
Drag(n) == budget' = Clamp(n)

\* words: The bounded drag domain includes both out-of-range endpoints.
Next == Step(-1) \/ Step(1) \/ (\E n \in 0..21 : Drag(n))

\* words: Every reachable budget is an integer number of units within the allowed range.
InRange == budget \in 1..20

THEOREM InitialSafety == Init => InRange
BY SMT DEF Init, InRange

THEOREM StepSafety == InRange /\ Next => InRange'
<1>1. ASSUME NEW n \in Int PROVE Clamp(n) \in 1..20
  BY SMT DEF Clamp
<1>2. QED BY <1>1, SMT DEF InRange, Next, Step, Drag
====
