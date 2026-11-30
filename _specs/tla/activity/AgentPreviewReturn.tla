---- MODULE AgentPreviewReturn ----
EXTENDS TLAPS
\* models: ui/src/app/view-store.ts
VARIABLES current, origin
vars == <<current, origin>>
Agents == {"a1", "a2"}
\* words: Start on an agent window with no preview in progress.
Init == current \in Agents /\ origin = "none"
\* code: ui/src/app/view-store.ts:402
\* words: Walking changes the displayed agent but keeps the first agent remembered.
Walk == /\ current' \in Agents \ {current}
        /\ origin' = IF origin = "none" THEN current ELSE origin
\* code: ui/src/app/view-store.ts:420
\* words: Leaving without choosing restores the original window.
Cancel == /\ origin \in Agents
          /\ current' = origin
          /\ origin' = "none"
\* code: ui/src/app/view-store.ts:430
\* words: Choosing keeps the displayed window and forgets its preview origin.
Choose == /\ origin \in Agents
          /\ UNCHANGED current
          /\ origin' = "none"
Next == Walk \/ Cancel \/ Choose
Spec == Init /\ [][Next]_vars
\* words: Current and remembered windows are valid.
Safe == current \in Agents /\ origin \in Agents \cup {"none"}
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Agents
THEOREM StepSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Walk, Cancel, Choose, Agents
THEOREM OriginStable == Safe /\ Walk /\ origin # "none" => origin' = origin
BY DEF Walk
THEOREM ReturnCorrect == Cancel => current' = origin /\ origin' = "none"
BY DEF Cancel
THEOREM ChoiceCorrect == Choose => current' = current /\ origin' = "none"
BY DEF Choose
====
