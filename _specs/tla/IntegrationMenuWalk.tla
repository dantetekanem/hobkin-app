---- MODULE IntegrationMenuWalk ----
\* models: ui/src/app/screens.ts
VARIABLES present, hidden, opened
vars == <<present, hidden, opened>>
\* words: A representative integration screen may be present, hidden or current.
Init == /\ present \in BOOLEAN /\ hidden \in BOOLEAN /\ opened = FALSE
\* code: ui/src/app/screens.ts:66
\* words: The menu preference may change.
Preference == /\ hidden' \in BOOLEAN /\ UNCHANGED <<present, opened>>
\* code: ui/src/app/screens.ts:90
\* words: A present screen may be opened or closed.
Navigate == /\ opened' \in BOOLEAN /\ (opened' => present)
            /\ UNCHANGED <<present, hidden>>
\* words: An integration in the walk must exist and be visible or currently open.
InWalk == present /\ (~hidden \/ opened)
Next == Preference \/ Navigate
\* words: An absent screen never enters the walk; a hidden screen enters only while open.
Safety == /\ present \in BOOLEAN /\ hidden \in BOOLEAN /\ opened \in BOOLEAN
          /\ (opened => present)
          /\ (~present => ~InWalk)
          /\ (present /\ hidden => (InWalk <=> opened))
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, InWalk
THEOREM StepSafety == Safety /\ Next => Safety'
<1>1. Safety /\ Preference => Safety'
  BY DEF Safety, Preference, InWalk
<1>2. Safety /\ Navigate => Safety'
  BY DEF Safety, Navigate, InWalk
<1> QED BY <1>1, <1>2 DEF Next
====
