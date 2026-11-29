---- MODULE WorkingLine ----
EXTENDS Naturals
\* models: packages/hobkin/src/cli/pulse.mjs
CONSTANT Limit
VARIABLES finished, pending, previous

\* words: Count the output of one active message, excluding the fixed prompt.
Init == /\ finished = 0 /\ pending = 0 /\ previous = 0
Total == finished + pending

\* code: packages/hobkin/src/cli/pulse.mjs:79
\* words: One estimated token arrives.
Arrive == /\ Total < Limit
          /\ pending' = pending + 1
          /\ finished' = finished
          /\ previous' = Total

\* code: packages/hobkin/src/cli/pulse.mjs:92
\* words: Ending a message retains the larger of its estimate and the reported output.
EndMessage == \E reported \in 0..Limit:
    /\ finished' = finished + IF reported > pending THEN reported ELSE pending
    /\ finished' <= Limit
    /\ pending' = 0
    /\ previous' = Total

Next == Arrive \/ EndMessage
Invariant == Total >= previous

THEOREM InitSafe == Init => Invariant
BY DEF Init, Invariant, Total

THEOREM StepSafe == Next => Invariant'
BY DEF Next, Arrive, EndMessage, Invariant, Total
====
