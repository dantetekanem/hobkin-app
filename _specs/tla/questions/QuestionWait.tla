---- MODULE QuestionWait ----
EXTENDS Naturals
\* models: ui/src/features/questions/queue.ts, ui/src/features/questions/QuestionSheet.tsx

VARIABLES pending, covered, idle

\* words: Two questions at most, each with a three-tick abstract wait.
Inv == pending \in 0..2 /\ covered \in BOOLEAN /\ idle \in 0..2
        /\ (pending = 0 => idle = 0)

\* words: Nothing is waiting and onboarding is closed.
Init == pending = 0 /\ covered = FALSE /\ idle = 0

\* code: ui/src/features/questions/queue.ts:63
\* words: A distinct question joins the queue within the finite bound.
Raise == /\ pending < 2 /\ pending' = pending + 1
         /\ UNCHANGED <<covered, idle>>

\* code: ui/src/features/questions/queue.ts:88
\* words: A valid answer or explicit deferral removes the visible head and resets the clock.
Leave == /\ pending > 0 /\ ~covered /\ pending' = pending - 1
         /\ idle' = 0 /\ UNCHANGED covered

\* code: ui/src/features/questions/queue.ts:136
\* words: Uncovered idle time advances, or expires the head on the third tick.
Tick == /\ pending > 0 /\ ~covered
        /\ IF idle = 2 THEN /\ pending' = pending - 1 /\ idle' = 0
                        ELSE /\ pending' = pending /\ idle' = idle + 1
        /\ UNCHANGED covered

\* code: ui/src/features/questions/QuestionSheet.tsx:61
\* words: Opening or closing onboarding resets the sheet clock without removing questions.
Cover == /\ covered' = ~covered /\ idle' = 0 /\ UNCHANGED pending

\* code: ui/src/features/questions/QuestionSheet.tsx:128
\* words: Moving to another of the questions asked in a row gives it a whole wait and removes nothing.
Step == /\ pending > 0 /\ ~covered /\ idle' = 0
        /\ UNCHANGED <<pending, covered>>

\* words: Engaged time and invalid answers are stuttering steps; ticks occur only when idle.
Next == Raise \/ Leave \/ Tick \/ Cover \/ Step

\* words: The sheet clock is bounded and an empty queue has no elapsed wait.
THEOREM InitiallySafe == Init => Inv
PROOF BY DEF Init, Inv

\* words: Every modeled transition preserves the bounded queue and clock.
THEOREM Preserved == Inv /\ Next => Inv'
PROOF BY DEF Inv, Next, Raise, Leave, Tick, Cover, Step
====
