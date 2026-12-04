---- MODULE GitHubConnectionDisplay ----
EXTENDS TLAPS
\* models: integrations/github/host/gh.ts
VARIABLES outcome, found
Outcomes == {"missing", "signed-out", "refused", "timeout", "offline", "partial", "answer"}

\* words: The result category determines whether data or a connection problem is shown.
Classification(o) == CASE o = "missing" -> "missing"
  [] o \in {"signed-out", "refused"} -> "signed-out"
  [] o \in {"timeout", "offline"} -> "failed"
  [] OTHER -> "connected"

\* words: Start with a missing program observation.
Init == /\ outcome = "missing" /\ found = Classification(outcome)

\* code: integrations/github/host/gh.ts:226
\* words: A read result replaces the displayed connection category.
Observe == /\ outcome' \in Outcomes /\ found' = Classification(outcome')

\* words: No result is described as connected unless it carries usable data.
Inv == /\ outcome \in Outcomes /\ found = Classification(outcome)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Outcomes

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMT DEF Inv, Observe

THEOREM ConnectedData == Inv /\ found = "connected" => outcome \in {"partial", "answer"}
BY SMT DEF Inv, Outcomes, Classification
====
