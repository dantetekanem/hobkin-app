---- MODULE GitHubIssueMembership ----
EXTENDS TLAPS
\* models: integrations/github/host/gh.ts
VARIABLES assigned, authored, rows

\* words: One issue identity is included once if either source contains it, retaining both membership flags.
Projection(a, b) == IF a \/ b THEN {[number |-> 10, assigned |-> a, authored |-> b]} ELSE {}

\* words: The initial observation has no issue.
Init == /\ assigned = FALSE /\ authored = FALSE /\ rows = {}

\* code: integrations/github/host/gh.ts:167
\* words: A new answer replaces the observation with the union of its two issue lists.
Observe == /\ assigned' \in BOOLEAN /\ authored' \in BOOLEAN
           /\ rows' = Projection(assigned', authored')

\* words: Each observation corresponds exactly to the membership flags, never duplicating the issue.
Inv == /\ assigned \in BOOLEAN /\ authored \in BOOLEAN
       /\ rows = Projection(assigned, authored)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Projection

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMT DEF Inv, Observe, Projection

THEOREM SharedIssue == Inv /\ assigned /\ authored =>
  rows = {[number |-> 10, assigned |-> TRUE, authored |-> TRUE]}
BY SMT DEF Inv, Projection
====
