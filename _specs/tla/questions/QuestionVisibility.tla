---- MODULE QuestionVisibility ----
EXTENDS Sequences
\* models: ui/src/features/questions/queue.ts, ui/src/features/questions/QuestionSheet.tsx
VARIABLES waiting, covered, shown

Ids == {"a", "b"}
Queues == {<<>>, <<"a">>, <<"b">>, <<"a", "b">>, <<"b", "a">>}

\* words: A covered sheet displays nothing; otherwise it displays only the oldest waiting question.
Visible(q, c) == IF c \/ q = <<>> THEN "none" ELSE Head(q)

\* words: Initially there is nothing to display.
Init == waiting = <<>> /\ covered = FALSE /\ shown = "none"

\* code: ui/src/features/questions/queue.ts:98
\* words: Observe a bounded queue and whether setup or the tour covers the window.
Observe == /\ waiting' \in Queues
           /\ covered' \in BOOLEAN
           /\ shown' = Visible(waiting', covered')

\* words: The only modeled transition is a display observation, not an answer.
Next == Observe

\* words: Setup and tour conceal the sheet, and the visible identity never jumps the queue.
Safe == /\ (covered => shown = "none")
        /\ (~covered => shown = IF waiting = <<>> THEN "none" ELSE Head(waiting))

THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe

THEOREM Preserved == Observe => Safe'
BY DEF Observe, Safe, Visible
====
