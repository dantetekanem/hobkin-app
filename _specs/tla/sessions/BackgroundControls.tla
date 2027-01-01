---- MODULE BackgroundControls ----
\* models: ui/src/features/background-commands/actions.ts
\* words: One mounted command row. Stop needs two presses; output reads and a stop can overlap but not duplicate.
EXTENDS Naturals, TLAPS
VARIABLES armed, presses, stops, reads, hasOutput, readError, refused, expired
vars == <<armed, presses, stops, reads, hasOutput, readError, refused, expired>>

Init == /\ armed = FALSE /\ presses = 0 /\ stops = 0 /\ reads = 0
        /\ hasOutput = FALSE /\ readError = FALSE /\ refused = FALSE /\ expired = FALSE

\* words: The first press asks for confirmation but sends nothing.
\* code: ui/src/features/background-commands/actions.ts:47
Ask == /\ stops = 0 /\ ~armed /\ armed' = TRUE /\ presses' = 1 /\ refused' = FALSE
       /\ UNCHANGED <<stops, reads, hasOutput, readError, expired>>

\* words: Timeout or disposal disarms. The history bit expired distinguishes expiry from the initial state for coverage.
\* code: ui/src/features/background-commands/actions.ts:40
Expire == /\ armed /\ armed' = FALSE /\ presses' = 0 /\ expired' = TRUE
          /\ UNCHANGED <<stops, reads, hasOutput, readError, refused>>

\* code: ui/src/features/background-commands/actions.ts:52
Confirm == /\ armed /\ stops = 0 /\ armed' = FALSE /\ presses' = presses + 1 /\ stops' = stops + 1
           /\ UNCHANGED <<reads, hasOutput, readError, refused, expired>>

\* words: Both success and refusal require fresh confirmation next time.
\* code: ui/src/features/background-commands/actions.ts:58
StopReply == /\ stops = 1 /\ stops' = stops - 1 /\ refused' \in BOOLEAN /\ presses' = 0
             /\ UNCHANGED <<armed, reads, hasOutput, readError, expired>>

\* words: Opening the output or pressing Refresh while idle starts a single read.
\* code: ui/src/features/background-commands/actions.ts:64
Read == /\ reads = 0 /\ reads' = reads + 1
        /\ UNCHANGED <<armed, presses, stops, hasOutput, readError, refused, expired>>

\* words: A failed read leaves the last successful output intact.
\* code: ui/src/features/background-commands/actions.ts:67
ReadReply == /\ reads = 1 /\ reads' = reads - 1 /\ readError' \in BOOLEAN
             /\ hasOutput' = (~readError' \/ hasOutput)
             /\ UNCHANGED <<armed, presses, stops, refused, expired>>

Next == Ask \/ Expire \/ Confirm \/ StopReply \/ Read \/ ReadReply
Spec == Init /\ [][Next]_vars
Safe == /\ armed \in BOOLEAN /\ expired \in BOOLEAN /\ refused \in BOOLEAN
        /\ hasOutput \in BOOLEAN /\ readError \in BOOLEAN
        /\ stops \in {0, 1} /\ reads \in {0, 1} /\ presses \in {0, 1, 2}
        /\ (armed <=> presses = 1) /\ (stops = 1 <=> presses = 2)
        /\ (refused => presses = 0)

THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Safe

THEOREM StepSafe == Safe /\ [Next]_vars => Safe' /\ (hasOutput => hasOutput')
BY SMT DEF Safe, Next, Ask, Expire, Confirm, StopReply, Read, ReadReply, vars

THEOREM AlwaysSafe == Spec => []Safe
BY InitSafe, StepSafe, PTL DEF Spec
====
