---- MODULE MemoryDraftWarning ----
\* models: ui/src/features/memory/store.ts
CONSTANT Versions
VARIABLES draft, opened, current, warning

\* words: With no draft or version there is no warning.
Init == draft = FALSE /\ opened = "none" /\ current = "none" /\ warning = FALSE

\* code: ui/src/features/memory/store.ts:125
\* words: A warning requires a draft and two known, differing versions.
Display == \E d \in BOOLEAN, o, c \in Versions :
  /\ draft' = d /\ opened' = o /\ current' = c
  /\ warning' = (d /\ o # "none" /\ c # "none" /\ o # c)

\* words: The warning exactly reflects whether a known draft version differs from the current one.
Correct == warning = (draft /\ opened # "none" /\ current # "none" /\ opened # current)

THEOREM InitialCorrect == Init => Correct
BY DEF Init, Correct

THEOREM DisplayCorrect == Display => Correct'
BY DEF Display, Correct
====
