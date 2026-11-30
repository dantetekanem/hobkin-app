---- MODULE NoteLogFold ----
EXTENDS TLAPS
\* models: shared/review/notes.ts
VARIABLES saved, visible
vars == <<saved, visible>>
\* words: Two distinct note identities, each absent or authored by one of two people.
Ids == {"a", "b"}
Authors == {"absent", "user", "hobkin"}
\* words: The folded display has exactly the latest author for each present identity.
Consistent == /\ saved \in [Ids -> Authors] /\ visible = saved
\* words: Both notes begin absent.
Init == /\ saved = [i \in Ids |-> "absent"] /\ visible = saved
\* code: shared/review/notes.ts:39
\* words: A put or remove sets the latest value for one identity and folds the log.
Observe(id,author) == /\ saved' = [saved EXCEPT ![id] = author]
                    /\ visible' = [visible EXCEPT ![id] = author]
Next == \E id \in Ids, author \in Authors: Observe(id,author)
Spec == Init /\ [][Next]_vars
THEOREM InitialConsistency == Init => Consistent
BY DEF Init, Consistent, Ids, Authors
THEOREM PreserveConsistency == Consistent /\ [Next]_vars => Consistent'
BY DEF Consistent, Next, Observe, vars, Ids, Authors
====
