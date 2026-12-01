---- MODULE ClaudeInfoLabels ----
EXTENDS Sequences
\* models: ui/src/features/work/agent-slash.ts
VARIABLE offered
\* words: Window labels are always shown first.
Own == <<"model", "effort">>
\* words: These sample lists include empty, ordinary and duplicate window labels.
Inputs == {<<>>, <<"usage">>, <<"model", "usage", "effort", "context">>, <<"context", "usage">>}
\* words: The screen removes duplicate window labels but keeps the remaining order.
Display == CASE offered = <<>> -> Own
             [] offered = <<"usage">> -> <<"model", "effort", "usage">>
             [] offered = <<"context", "usage">> -> <<"model", "effort", "context", "usage">>
             [] OTHER -> <<"model", "effort", "usage", "context">>
\* words: The empty list is the initial observation.
Init == offered = <<>>
\* code: ui/src/features/work/agent-slash.ts:20
\* words: The passive list may receive any sample input.
Observe == offered' \in Inputs
\* words: Only the list observation changes.
Next == Observe
\* words: The display begins with the reserved labels and its remaining entries preserve the information labels.
Invariant == /\ offered \in Inputs
             /\ (offered = <<>> => Display = Own)
             /\ (offered = <<"usage">> => Display = <<"model", "effort", "usage">>)
             /\ (offered = <<"context", "usage">> => Display = <<"model", "effort", "context", "usage">>)
             /\ (offered = <<"model", "usage", "effort", "context">> => Display = <<"model", "effort", "usage", "context">>)
THEOREM InitialSafety == Init => Invariant
BY DEF Init, Invariant, Display, Own, Inputs
THEOREM StepSafety == Invariant /\ Next => Invariant'
BY DEF Invariant, Next, Observe, Display, Own, Inputs
====
