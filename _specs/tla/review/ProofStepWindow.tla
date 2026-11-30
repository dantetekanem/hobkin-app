---------------- MODULE ProofStepWindow ----------------
EXTENDS Integers
\* models: ui/src/features/proofs/graph/step.ts
VARIABLES length, selected, start

\* words: A nonempty counterexample has a selected position and a visible window.
vars == <<length, selected, start>>

\* words: Up to six positions fit in the window.
Size(n) == IF n < 6 THEN n ELSE 6

\* words: Start with the first position selected.
Init == /\ length \in 1..8 /\ selected = 0 /\ start = 0

\* words: Move the window only if the newly selected position falls outside it.
\* code: ui/src/features/proofs/graph/step.ts:334
Select == /\ UNCHANGED length
          /\ selected' \in 0..(length-1)
          /\ start' = IF selected' < start THEN selected'
                       ELSE IF selected' >= start + Size(length)
                            THEN selected' - Size(length) + 1 ELSE start

\* words: The visible range stays inside the trace and contains the selection.
Safety == /\ length \in 1..8
          /\ selected \in 0..(length-1)
          /\ start \in 0..(length-Size(length))
          /\ start <= selected /\ selected < start + Size(length)

\* words: A user can select a position or leave the window unchanged.
Spec == Init /\ [][Select]_vars

THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, Size

THEOREM SelectSafety == Safety /\ Select => Safety'
BY DEF Safety, Select, Size

THEOREM StutterSafety == Safety /\ UNCHANGED vars => Safety'
BY DEF Safety, vars
======================================================
