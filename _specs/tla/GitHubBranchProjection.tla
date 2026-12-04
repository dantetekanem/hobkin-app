---- MODULE GitHubBranchProjection ----
EXTENDS TLAPS
\* models: integrations/github/host/gh.ts
VARIABLES base, head, fork, shownBase, shownHead
Names == {"main", "topic", "absent"}

\* words: Missing branch names remain absent, and a fork's head is not a branch of this repository.
HeadOf(h, f) == IF f THEN "absent" ELSE h

\* words: Start with a cached answer that carried neither branch name.
Init == /\ base = "absent" /\ head = "absent" /\ fork = FALSE
        /\ shownBase = "absent" /\ shownHead = "absent"

\* code: integrations/github/host/gh.ts:152
\* words: Observe branch names from an answer, omitting invalid or missing names and cross-repository heads.
Observe == /\ base' \in Names /\ head' \in Names /\ fork' \in BOOLEAN
           /\ shownBase' = base' /\ shownHead' = HeadOf(head', fork')

\* words: Only a valid head belonging to this repository is available to stack construction.
Inv == /\ base \in Names /\ head \in Names /\ fork \in BOOLEAN
       /\ shownBase = base /\ shownHead = HeadOf(head, fork)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Names, HeadOf

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMT DEF Inv, Observe, HeadOf

THEOREM NoForkHead == Inv /\ fork => shownHead = "absent"
BY SMT DEF Inv, HeadOf
====
