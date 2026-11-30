---- MODULE GitHubErrorDisplay ----
EXTENDS TLAPS
\* models: integrations/github/host/github.ts
VARIABLES source, displayed

\* words: Only the recognized synthetic secret category needs removal; ordinary error text remains visible.
Sanitized(s) == IF s = "recognized-secret" THEN "redacted" ELSE s

\* words: Begin with an ordinary error observation.
Init == /\ source = "ordinary" /\ displayed = "ordinary"

\* code: integrations/github/host/github.ts:50
\* words: An error observation is sanitized before it is displayed.
Observe == /\ source' \in {"ordinary", "recognized-secret"}
           /\ displayed' = Sanitized(source')

\* words: Recognized secret contents are never present in the displayed error.
Inv == /\ displayed = Sanitized(source)
       /\ source \in {"ordinary", "recognized-secret"}
       /\ displayed # "recognized-secret"

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Sanitized

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMT DEF Inv, Observe, Sanitized
====
