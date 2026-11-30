------------------------- MODULE WorkIssueChip -------------------------
\* models: integrations/github/window/issue-work.ts
VARIABLES place, target, warns

\* words: Observe only whether an issue's Work row is visible and whether its chip links or asks for attention.
vars == <<place, target, warns>>
\* words: A snapshot may show a card, queue row, merging row, or nothing.
Places == {"card", "queue", "merging", "absent"}
\* words: Only cards or queue rows have a navigation target in the current implementation.
Links(p) == p \in {"card", "queue"}
\* words: Only cards have warning emphasis.
Warns(p) == p = "card"
\* words: Before a snapshot, the issue has no link or warning.
Init == /\ place = "absent"
        /\ target = FALSE
        /\ warns = FALSE
\* code: integrations/github/window/issue-work.ts:24
\* code: integrations/github/window/issue-work.ts:101
\* words: A new snapshot is projected onto the chip without changing any work.
Observe == \E p \in Places:
    /\ place' = p
    /\ target' = Links(p)
    /\ warns' = Warns(p)
\* words: An issue never asks for attention without a visible destination.
Safe == warns => target
\* words: Changes in the snapshot are observational only.
Spec == Init /\ [][Observe]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe
THEOREM ObservationSafety == Safe /\ [Observe]_vars => Safe'
BY DEF Safe, Observe, vars, Links, Warns
=============================================================================
