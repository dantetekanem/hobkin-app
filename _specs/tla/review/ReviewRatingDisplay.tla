---- MODULE ReviewRatingDisplay ----
EXTENDS TLAPS
\* models: ui/src/features/review/panel/needs.ts
VARIABLE present, mismatch, carried, older, working, rows, quiet
\* words: No rating is displayed initially.
Init == /\ present = FALSE /\ mismatch = FALSE /\ carried = FALSE /\ older = FALSE
        /\ working = FALSE /\ rows = FALSE /\ quiet = "unrated"
\* code: ui/src/features/review/panel/needs.ts:166
\* words: Display the age of a supplied rating or a quiet notice when no rating is supplied.
Show == \E p, m, c, w \in BOOLEAN:
    /\ present' = p /\ mismatch' = m /\ carried' = c
    /\ older' = (p /\ (m \/ c))
    /\ working' = w /\ rows' = p
    /\ quiet' = IF p THEN "none" ELSE IF w THEN "pending" ELSE "unrated"
\* words: A display update replaces the preceding observation.
Next == Show
\* words: Old ratings are labeled, while a missing rating has no score rows and has a notice matching the supplied status.
Safe == /\ older = (present /\ (mismatch \/ carried))
        /\ rows = present
        /\ quiet = (IF present THEN "none" ELSE IF working THEN "pending" ELSE "unrated")
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM ShowSafe == Show => Safe'
BY DEF Show, Safe
====
