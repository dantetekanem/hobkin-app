---- MODULE ReviewOpenBudget ----
\* models: ui/src/features/review/graph/focus.ts
EXTENDS Naturals, TLAPS
VARIABLES base, shown, remaining
vars == <<base, shown, remaining>>
\* words: The already planned cards and group headings fit within the card budget.
Init == base \in 0..60 /\ shown = 0 /\ remaining = 60 - base
\* words: An opened group can only show as many requested members as remaining room permits.
Fit(n, room) == IF n <= room THEN n ELSE room
\* code: ui/src/features/review/graph/focus.ts:400
\* words: Admit members of an open group, spending exactly the remaining allowance used.
Open == \E n \in 1..60:
  /\ shown' = shown + Fit(n, remaining)
  /\ remaining' = remaining - Fit(n, remaining)
  /\ UNCHANGED base
\* code: ui/src/features/review/graph/focus.ts:398
\* words: Recompute an opening plan with all the available room initially restored.
Reset == shown' = 0 /\ remaining' = 60 - base /\ UNCHANGED base
Next == Open \/ Reset
\* words: The original cards plus displayed group members never exceed the budget.
Safe == /\ base \in 0..60 /\ shown \in 0..60 /\ remaining \in 0..60
        /\ base + shown + remaining = 60
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Open, Reset, Fit
====
