---- MODULE NoteMarkerCounts ----
EXTENDS Naturals, TLAPS
\* models: shared/review/notes.ts
VARIABLES comment, question, comments, questions, node, wire, lines
vars == <<comment, question, comments, questions, node, wire, lines>>
\* words: A note is absent or points to one of four target kinds on the same step.
Targets == {"none", "step", "node", "wire", "lines"}
\* words: Each matching note contributes exactly one to a count.
Count(p) == IF p THEN 1 ELSE 0
Marker(c,q,t) == Count(c = t) + Count(q = t)
\* words: The step counts every present note; each particular marker counts only its own notes.
Consistent == /\ comment \in Targets /\ question \in Targets
              /\ comments = Count(comment # "none")
              /\ questions = Count(question # "none")
              /\ node = Marker(comment, question, "node")
              /\ wire = Marker(comment, question, "wire")
              /\ lines = Marker(comment, question, "lines")
\* words: An empty note list has no counts.
Init == /\ comment = "none" /\ question = "none"
        /\ comments = 0 /\ questions = 0 /\ node = 0 /\ wire = 0 /\ lines = 0
\* code: shared/review/notes.ts:59
\* words: Recompute displayed counts from an observed pair of notes.
Observe(c,q) == /\ comment' = c /\ question' = q
                /\ comments' = Count(c # "none") /\ questions' = Count(q # "none")
                /\ node' = Marker(c,q,"node")
                /\ wire' = Marker(c,q,"wire")
                /\ lines' = Marker(c,q,"lines")
Next == \E c,q \in Targets: Observe(c,q)
Spec == Init /\ [][Next]_vars
THEOREM InitiallyConsistent == Init => Consistent
BY DEF Init, Consistent, Count, Marker, Targets
THEOREM PreserveCounts == Consistent /\ [Next]_vars => Consistent'
BY DEF Consistent, Next, Observe, Count, Marker, Targets, vars
====
