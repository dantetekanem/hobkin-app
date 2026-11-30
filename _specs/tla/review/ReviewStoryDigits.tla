---- MODULE ReviewStoryDigits ----
\* models: ui/src/features/review/story/digits.ts
EXTENDS Naturals, TLC
VARIABLES total, pending, jump
\* words: One digit may wait, and zero jump means no step has been committed.
vars == <<total, pending, jump>>
\* words: Nine and twelve steps represent short and two-digit stories.
Init == total \in {9, 12} /\ pending = FALSE /\ jump = 0
\* words: A one-based destination never exceeds the last step.
Clip(n) == IF n <= total THEN n ELSE total
\* code: ui/src/features/review/story/digits.ts:28
\* words: A new digit starts a buffer if it can grow, otherwise jumps immediately; this includes a press after expiry.
First == \E d \in 0..9:
  /\ pending' = (d = 1 /\ total = 12)
  /\ jump' = IF pending' THEN 0 ELSE Clip(IF d = 0 THEN 10 ELSE d)
  /\ UNCHANGED total
\* code: ui/src/features/review/story/digits.ts:28
\* words: A second digit inside the window commits the two-digit number once.
Second == /\ pending /\ \E d \in 0..9:
  /\ pending' = FALSE /\ jump' = Clip(10 + d) /\ UNCHANGED total
\* code: ui/src/features/review/story/digits.ts:39
\* words: When the waiting digit commits on timeout, it goes to step one.
Timeout == /\ pending /\ pending' = FALSE /\ jump' = 1 /\ UNCHANGED total
\* words: A digit can start a new number, finish a pending number or time out.
Next == First \/ Second \/ Timeout
\* words: A committed destination exists and waiting never emits a jump.
Inv == /\ total \in {9, 12} /\ pending \in BOOLEAN /\ jump \in 0..total
       /\ (pending => (total = 12 /\ jump = 0))
\* words: The bounded digit parser follows the input and timeout actions.
Spec == Init /\ [][Next]_vars
THEOREM InitialSafe == Init => Inv
BY DEF Init, Inv
THEOREM PreserveSafe == Inv /\ Next => Inv'
BY DEF Inv, Next, First, Second, Timeout, Clip
====
