---- MODULE NoteRetention ----
EXTENDS TLAPS
\* models: ui/src/features/review/state/memory.ts
VARIABLES recent, note, draft, kept
vars == <<recent,note,draft,kept>>
\* words: A review with words is kept even when it falls outside the recent cache.
Keep(r,n,d) == r \/ n \/ d
\* words: A newly observed review is recent and has no words yet.
Init == /\ recent = TRUE /\ note = FALSE /\ draft = FALSE /\ kept = TRUE
\* code: ui/src/features/review/state/memory.ts:272
\* words: Recompute retention after a change in recency or saved words.
Observe == /\ recent' \in BOOLEAN /\ note' \in BOOLEAN /\ draft' \in BOOLEAN
           /\ kept' = Keep(recent',note',draft')
Spec == Init /\ [][Observe]_vars
\* words: Both notes and drafts imply retention independent of recency.
Safe == /\ recent \in BOOLEAN /\ note \in BOOLEAN /\ draft \in BOOLEAN
        /\ kept = Keep(recent,note,draft)
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe, Keep
THEOREM PreserveRetention == Safe /\ [Observe]_vars => Safe'
BY DEF Safe, Observe, vars
THEOREM WordsRetained == Safe /\ (note \/ draft) => kept
BY DEF Safe, Keep
====
