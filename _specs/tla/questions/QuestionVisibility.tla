---- MODULE QuestionVisibility ----
EXTENDS Sequences
\* models: ui/src/features/questions/queue.ts, ui/src/features/questions/QuestionSheet.tsx
VARIABLES waiting, covered, shown, prompt, typing, opened, peek

Ids == {"a", "b"}
Queues == {<<>>, <<"a">>, <<"b">>, <<"a", "b">>, <<"b", "a">>}

\* words: A covered sheet displays nothing; otherwise it displays only the oldest waiting question.
Visible(q, c) == IF c \/ q = <<>> THEN "none" ELSE Head(q)

\* words: Initially there is nothing to display.
Init == /\ waiting = <<>> /\ covered = FALSE /\ shown = "none"
        /\ prompt = FALSE /\ typing = FALSE /\ opened = "none" /\ peek = FALSE

\* code: ui/src/features/questions/queue.ts:126, ui/src/features/questions/queue.ts:118
\* words: Observe visibility and whether an existing prompt or typing keeps its keyboard.
Observe == /\ waiting' \in Queues
           /\ covered' \in BOOLEAN
           /\ shown' = Visible(waiting', covered')
           /\ prompt' \in BOOLEAN
           /\ typing' \in BOOLEAN
           /\ opened' \in Ids \cup {"none"}
           /\ peek' = (shown' # "none" /\ (prompt' \/ typing') /\ opened' # shown')

\* words: The only modeled transition is a display observation, not an answer.
Next == Observe

\* words: Setup conceals the sheet, the visible identity never jumps the queue, and an unopened question does not steal typing focus.
Safe == /\ (covered => shown = "none")
        /\ (~covered => shown = IF waiting = <<>> THEN "none" ELSE Head(waiting))
        /\ (shown = "none" => ~peek)
        /\ (shown # "none" /\ (prompt \/ typing) /\ opened # shown => peek)
        /\ (peek => shown # "none" /\ (prompt \/ typing) /\ opened # shown)

THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe

THEOREM Preserved == Observe => Safe'
BY DEF Observe, Safe, Visible
====
