---- MODULE ProjectArtifacts ----
\* models: ui/src/features/projects/Projects.tsx, ui/src/features/projects/ArtifactDesk.tsx, ui/src/features/projects/artifact-shelf.ts
\* words: One preview connection. Each seat identifies a home, chosen Work project and checkout. Local studios have no Work seat.
EXTENDS TLAPS
CONSTANTS Seats, None
ASSUME Distinct == None \notin Seats
VARIABLES chosen, paused, choice, pending, shown, saved, note
vars == <<chosen, paused, choice, pending, shown, saved, note>>

\* words: A stored note represents at least one successfully saved annotation on this shelf. Storage failures and note text are outside this model.
Init == /\ chosen = Seats /\ paused = {} /\ choice = None
        /\ pending = {} /\ shown = None /\ saved = {} /\ note = None

\* words: A new snapshot can add, pause or remove seats. A removed desk unmounts, not its saved shelf.
\* code: ui/src/features/projects/Projects.tsx:118
Roster == /\ chosen' \in SUBSET Seats /\ paused' \in SUBSET chosen'
          /\ shown' = IF choice \in chosen' THEN shown ELSE None
          /\ note' = IF choice \in chosen' /\ choice \in saved THEN choice ELSE None
          /\ UNCHANGED <<choice, pending, saved>>

\* words: An explicit choice resets the visible guide and reads only the shelf for the new key.
\* code: ui/src/features/projects/Projects.tsx:76
Select == /\ choice' \in chosen \cup {None} /\ choice' # choice
          /\ shown' = None
          /\ note' = IF choice' \in chosen /\ choice' \in saved THEN choice' ELSE None
          /\ UNCHANGED <<chosen, paused, pending, saved>>

\* words: Subscribe to the selected seat's read. An already cached answer can arrive on the next step.
\* code: ui/src/features/projects/ArtifactDesk.tsx:88
Ask == /\ choice \in chosen /\ choice \notin pending
       /\ pending' = pending \cup {choice}
       /\ UNCHANGED <<chosen, paused, choice, shown, saved, note>>

\* words: A late answer is invisible outside its keyed desk. A failed or mismatched answer supplies no guide.
\* code: ui/src/features/projects/ArtifactDesk.tsx:88
Answer == /\ \E seat \in pending :
                /\ pending' = pending \ {seat}
                /\ shown' = IF seat = choice /\ seat \in chosen THEN seat ELSE shown
          /\ UNCHANGED <<chosen, paused, choice, saved, note>>

\* words: Only the mounted seat receives the user's saved note, even while paused.
\* code: ui/src/features/projects/ArtifactDesk.tsx:115
Annotate == /\ choice \in chosen
            /\ saved' = saved \cup {choice} /\ note' = choice
            /\ UNCHANGED <<chosen, paused, choice, pending, shown>>

Next == Roster \/ Select \/ Ask \/ Answer \/ Annotate
Spec == Init /\ [][Next]_vars
TypeOK == /\ chosen \subseteq Seats /\ paused \subseteq chosen /\ pending \subseteq Seats
          /\ saved \subseteq Seats /\ choice \in Seats \cup {None}
          /\ shown \in Seats \cup {None} /\ note \in Seats \cup {None}
\* words: A visible guide belongs to the current, still tracked project.
GuideIsLocal == shown = None \/ (shown = choice /\ choice \in chosen)
\* words: Local notes are visible exactly on their chosen shelf. A pause does not hide them.
NoteIsLocal == note = (IF choice \in chosen /\ choice \in saved THEN choice ELSE None)
Safe == GuideIsLocal /\ NoteIsLocal

THEOREM AlwaysSafe == Spec => []Safe
<1>1. Init => Safe
  BY DEF Init, Safe, GuideIsLocal, NoteIsLocal
<1>2. Safe /\ [Next]_vars => Safe'
  <2>1. CASE Roster
    BY <2>1 DEF Roster, Safe, GuideIsLocal, NoteIsLocal
  <2>2. CASE Select
    BY <2>2 DEF Select, Safe, GuideIsLocal, NoteIsLocal
  <2>3. CASE Ask
    BY <2>3 DEF Ask, Safe, GuideIsLocal, NoteIsLocal
  <2>4. CASE Answer
    BY <2>4 DEF Answer, Safe, GuideIsLocal, NoteIsLocal
  <2>5. CASE Annotate
    BY <2>5 DEF Annotate, Safe, GuideIsLocal, NoteIsLocal
  <2>6. CASE UNCHANGED vars
    BY <2>6 DEF vars, Safe, GuideIsLocal, NoteIsLocal
  <2>7. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6 DEF Next
<1>3. QED BY PTL, <1>1, <1>2 DEF Spec
====
