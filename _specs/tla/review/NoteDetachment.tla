---- MODULE NoteDetachment ----
EXTENDS TLAPS
\* models: shared/review/notes.ts, shared/review/lines.ts
VARIABLES source, detached, retained, counted
vars == <<source, detached, retained, counted>>
\* words: The source either matches the note or is different or missing.
Sources == {"match", "different", "missing"}
\* words: The note remains available and counted even when its anchor does not match.
Safe == /\ source \in Sources
        /\ detached = (source # "match")
        /\ retained = TRUE
        /\ counted = TRUE
\* words: Start with a single attached line note.
Init == /\ source = "match" /\ detached = FALSE
        /\ retained = TRUE /\ counted = TRUE
\* code: shared/review/notes.ts:168
\* words: Reclassify an existing note without modifying the note list or marker.
Observe == /\ source' \in Sources
           /\ detached' = (source' # "match")
           /\ UNCHANGED <<retained, counted>>
Spec == Init /\ [][Observe]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Sources
THEOREM ObserveSafety == Safe /\ [Observe]_vars => Safe'
BY DEF Safe, Observe, vars, Sources
====
