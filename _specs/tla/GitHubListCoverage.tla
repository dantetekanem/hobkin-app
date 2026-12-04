---- MODULE GitHubListCoverage ----
EXTENDS Naturals, TLAPS
\* models: integrations/github/host/gh.ts
VARIABLES received, total, more

\* words: An empty complete list is not truncated.
Init == /\ received = 0 /\ total = 0 /\ more = FALSE

\* code: integrations/github/host/gh.ts:209
\* words: A list is marked incomplete if the reported total exceeds the number of returned rows.
Observe == /\ received' \in 0..2 /\ total' \in 0..3
           /\ more' = (total' > received')

\* words: The truncation indicator depends on the raw result count rather than filtered visible rows.
Inv == /\ received \in 0..2 /\ total \in 0..3
       /\ more = (total > received)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMT DEF Inv, Observe

THEOREM CompleteList == Inv /\ total = received => ~more
BY SMT DEF Inv
====
