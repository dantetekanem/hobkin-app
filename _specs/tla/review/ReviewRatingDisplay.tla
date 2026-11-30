---- MODULE ReviewRatingDisplay ----
EXTENDS TLAPS
\* models: ui/src/features/review/panel/needs.ts
VARIABLE present, mismatch, carried, older
\* words: No rating is displayed initially.
Init == /\ present = FALSE /\ mismatch = FALSE /\ carried = FALSE /\ older = FALSE
\* code: ui/src/features/review/panel/needs.ts:166
\* words: Display a supplied rating as old whenever its commit differs or the host identifies it as carried.
Show == \E p, m, c \in BOOLEAN:
    /\ present' = p /\ mismatch' = m /\ carried' = c
    /\ older' = (p /\ (m \/ c))
\* words: A display update replaces the preceding observation.
Next == Show
\* words: A stale supplied rating is never presented as current, and a missing rating has no stale label.
Safe == older = (present /\ (mismatch \/ carried))
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM ShowSafe == Show => Safe'
BY DEF Show, Safe
====
