---- MODULE WorkingLine ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/pulse.mjs
\* words: The most output tokens the bounded check lets one run count.
CONSTANT Limit
\* words: The bound is a natural number.
ASSUME LimitNat == Limit \in Nat
VARIABLES finished, pending, previous
vars == <<finished, pending, previous>>

\* words: Count the output of one active message, excluding the fixed prompt.
Init == /\ finished = 0 /\ pending = 0 /\ previous = 0
\* words: The count the line shows: the ended messages plus the one in flight.
Total == finished + pending

\* code: packages/hobkin/src/cli/pulse.mjs:86
\* words: One estimated token arrives.
Arrive == /\ Total < Limit
          /\ pending' = pending + 1
          /\ finished' = finished
          /\ previous' = Total

\* code: packages/hobkin/src/cli/pulse.mjs:98
\* words: Ending a message retains the larger of its estimate and the reported output.
EndMessage == \E reported \in 0..Limit:
    /\ finished' = finished + IF reported > pending THEN reported ELSE pending
    /\ finished' <= Limit
    /\ pending' = 0
    /\ previous' = Total

\* words: Tokens arrive and messages end.
Next == Arrive \/ EndMessage
\* words: The count starts at zero and follows arrivals and message ends.
Spec == Init /\ [][Next]_vars
\* words: Every count is a natural number.
TypeOK == finished \in Nat /\ pending \in Nat /\ previous \in Nat
\* words: The count never goes down.
Invariant == Total >= previous
\* words: Both hold together.
Inv == TypeOK /\ Invariant

THEOREM InitSafe == Init => Inv
BY DEF Init, Inv, TypeOK, Invariant, Total

THEOREM StepSafe == Inv /\ Next => Inv'
BY LimitNat DEF Inv, TypeOK, Next, Arrive, EndMessage, Invariant, Total
====
