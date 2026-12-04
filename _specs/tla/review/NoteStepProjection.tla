---- MODULE NoteStepProjection ----
EXTENDS Naturals, TLAPS
\* models: shared/review/notes.ts
VARIABLES first, second, ac, aq, bc, bq
vars == <<first, second, ac, aq, bc, bq>>
\* words: Each of two note identities is absent or has a step and intent.
Choices == {"none", "a-comment", "a-question", "b-comment", "b-question"}
\* words: A note contributes once to its current step and intent.
Count(x,y,k) == (IF x = k THEN 1 ELSE 0) + (IF y = k THEN 1 ELSE 0)
\* words: The story counts reflect the latest folded notes, not historical entries.
Safe == /\ first \in Choices /\ second \in Choices
        /\ ac = Count(first,second,"a-comment") /\ aq = Count(first,second,"a-question")
        /\ bc = Count(first,second,"b-comment") /\ bq = Count(first,second,"b-question")
\* words: An empty log contributes no notes to either step.
Init == /\ first = "none" /\ second = "none" /\ ac = 0 /\ aq = 0 /\ bc = 0 /\ bq = 0
\* words: Replace a folded note and recompute the story counts.
Project(x,y) == /\ first' = x /\ second' = y
                /\ ac' = Count(x,y,"a-comment") /\ aq' = Count(x,y,"a-question")
                /\ bc' = Count(x,y,"b-comment") /\ bq' = Count(x,y,"b-question")
\* code: shared/review/notes.ts:35
\* words: A put or remove changes only one identity before counting.
Update == \E x \in Choices: Project(x,second) \/ Project(first,x)
Spec == Init /\ [][Update]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Count, Choices
THEOREM UpdateSafety == Safe /\ [Update]_vars => Safe'
BY DEF Safe, Update, Project, vars, Choices
====
