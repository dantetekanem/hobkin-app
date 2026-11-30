---- MODULE WorkGradeDisplay ----
EXTENDS TLAPS
\* models: ui/src/features/work/change-list.ts
VARIABLES scored, review, display

\* words: The display always shows grades when scores exist, otherwise the reason for their absence.
Block(s, r) == IF s THEN "graded" ELSE
  CASE r \in {"running", "queued"} -> "grading"
    [] r = "failed" -> "review failed"
    [] r = "ready" -> "not graded"
    [] OTHER -> "not reviewed"

\* words: Start with no review or score.
Init == scored = FALSE /\ review = "none" /\ display = "not reviewed"

\* code: ui/src/features/work/change-list.ts:137
\* words: A new input snapshot renders the matching grade block.
Render(s, r) == /\ scored' = s /\ review' = r /\ display' = Block(s, r)

Next == \E s \in BOOLEAN, r \in {"none", "running", "queued", "failed", "ready"}: Render(s, r)

\* words: The displayed block matches the current input, never an empty placeholder.
Safety == display = Block(scored, review) /\ display # ""
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Block
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Render, Block
THEOREM ScorePrecedence == Safety => (scored = TRUE => display = "graded")
BY SMT DEF Safety, Block
====
