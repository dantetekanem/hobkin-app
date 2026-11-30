---- MODULE NoteMarkerCounts ----
EXTENDS Naturals, TLAPS
\* models: shared/review/notes.ts
VARIABLES comment, question, comments, questions, marker
vars == <<comment, question, comments, questions, marker>>
\* words: Each present note contributes exactly one to its intent count.
Count(p) == IF p THEN 1 ELSE 0
\* words: Two notes on the same step and node contribute to both displays.
Consistent == /\ comments = Count(comment)
              /\ questions = Count(question)
              /\ marker = comments + questions
\* words: An empty note list has no counts.
Init == /\ comment = FALSE /\ question = FALSE
        /\ comments = 0 /\ questions = 0 /\ marker = 0
\* code: shared/review/notes.ts:59
\* words: Recompute displayed counts from an observed pair of notes.
Observe(c,q) == /\ comment' = c /\ question' = q
                /\ comments' = Count(c) /\ questions' = Count(q)
                /\ marker' = Count(c) + Count(q)
Next == \E c,q \in BOOLEAN: Observe(c,q)
Spec == Init /\ [][Next]_vars
THEOREM InitiallyConsistent == Init => Consistent
BY DEF Init, Consistent, Count
THEOREM PreserveCounts == Consistent /\ Next => Consistent'
BY DEF Consistent, Next, Observe, Count
====
