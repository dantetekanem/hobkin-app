---- MODULE NoteDraft ----
EXTENDS TLAPS
\* models: ui/src/features/review/state/session.ts, ui/src/features/review/state/memory.ts
VARIABLES mode, draft, saved
vars == <<mode,draft,saved>>
Words == {"one", "two"}
\* words: Start without a note or draft.
Init == /\ mode = "idle" /\ draft = "none" /\ saved = "none"
\* words: Open a new draft, retaining previously entered words when reopening.
\* code: ui/src/features/review/state/session.ts:687
Start == /\ mode \in {"idle", "closed"} /\ mode' = "new"
         /\ draft' = (IF mode = "closed" THEN draft ELSE "none") /\ UNCHANGED saved
\* words: Enter nonempty words in the editor.
\* code: ui/src/features/review/state/memory.ts:390
Type == /\ mode \in {"new", "edit"} /\ draft' \in Words /\ UNCHANGED <<mode,saved>>
\* words: Open an existing saved note for editing.
\* code: ui/src/features/review/state/session.ts:723
Edit == /\ mode = "idle" /\ saved \in Words /\ mode' = "edit" /\ draft' = saved /\ UNCHANGED saved
\* words: Closing a fresh draft retains the words; abandoning an edit discards only the draft.
\* code: ui/src/features/review/state/session.ts:744
Close == /\ mode \in {"new", "edit"}
         /\ mode' = (IF mode = "new" THEN "closed" ELSE "idle")
         /\ draft' = (IF mode = "new" THEN draft ELSE "none") /\ UNCHANGED saved
\* words: Keep the entered words as the saved note and clear the draft.
\* code: ui/src/features/review/state/session.ts:729
Save == /\ mode \in {"new", "edit"} /\ draft \in Words
        /\ saved' = draft /\ mode' = "idle" /\ draft' = "none"
Next == Start \/ Type \/ Edit \/ Close \/ Save
Spec == Init /\ [][Next]_vars
\* words: An idle editor has no draft and an edit requires a saved note.
Safe == /\ mode \in {"idle", "closed", "new", "edit"}
        /\ draft \in (Words \cup {"none"}) /\ saved \in (Words \cup {"none"})
        /\ (mode = "idle" => draft = "none") /\ (mode = "edit" => saved \in Words)
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Words
THEOREM PreserveSafety == Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Start, Type, Edit, Close, Save, Words, vars
THEOREM CloseSafety == Close => /\ saved' = saved /\ (mode = "new" => draft' = draft) /\ (mode = "edit" => draft' = "none")
BY DEF Close
====
