---- MODULE ReviewCodeSelection ----
\* models: ui/src/features/review/state/session.ts, ui/src/features/review/code/CodePanel.tsx, shared/review/notes.ts
EXTENDS TLC, TLAPS
VARIABLES code, selection
vars == <<code, selection>>
\* words: Two distinct graph code targets represent the bounded sample.
Files == {"A", "B"}
\* words: The panel starts closed with no selected lines.
Init == code = "closed" /\ selection = "none"
\* code: ui/src/features/review/state/session.ts:453
\* words: Moving to another target clears the previous selection.
Navigate == \E f \in Files: /\ f # code /\ code' = f /\ selection' = "none"
\* code: ui/src/features/review/state/session.ts:749
\* words: Selecting lines records the file currently shown.
Pick == /\ code \in Files /\ selection' = code /\ UNCHANGED code
\* code: ui/src/features/review/state/session.ts:608
\* words: Closing the panel clears its selected lines.
Close == /\ code # "closed" /\ code' = "closed" /\ selection' = "none"
\* words: The panel can navigate, select or close.
Next == Navigate \/ Pick \/ Close
\* words: Selected lines belong only to the visible code file.
VisibleSelection == selection = "none" \/ selection = code
\* words: A newly projected note has a line target only when the current panel has a selection; other target kinds are abstracted by none.
NoteLine == IF selection = "none" THEN "none" ELSE selection
\* words: A line target belongs to the visible file and cannot survive closing or navigating to another file without a new selection.
JointSafety == /\ VisibleSelection
               /\ (NoteLine # "none" => code \in Files /\ NoteLine = code)
\* words: The panel stays in the finite domain and a selection is either absent or on an open file.
Safe == /\ code \in (Files \cup {"closed"})
        /\ selection \in (Files \cup {"none"})
        /\ JointSafety
\* words: The small panel model starts closed and follows these transitions.
Spec == Init /\ [][Next]_vars
\* words: Opening or closing the panel never leaves a selection from another target.
THEOREM InitialSelection == Init => VisibleSelection
BY DEF Init, VisibleSelection

\* words: Navigation, selection, closing and stuttering preserve selection ownership.
THEOREM PreserveSelection == VisibleSelection /\ [Next]_vars => VisibleSelection'
BY DEF VisibleSelection, Next, Navigate, Pick, Close, vars

\* words: The panel starts with no note line, so nothing points at a file it does not show.
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe, JointSafety, VisibleSelection, NoteLine, Files

\* words: Navigation, selection, closing and stuttering keep a new note's line on the file shown.
THEOREM PreserveJoint == Safe /\ [Next]_vars => Safe'
BY DEF Safe, JointSafety, VisibleSelection, NoteLine, Files, Next, Navigate, Pick, Close, vars
====
