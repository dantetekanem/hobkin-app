---- MODULE DurableLifecycle ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/hobkins.mjs
CONSTANT Limit
VARIABLES waiting, working
vars == <<waiting, working>>
\* words: Initially no durable records are live.
Init == waiting = 0 /\ working = 0
\* code: packages/hobkin/src/cli/hobkins.mjs:312
\* words: Start without a message reserves one waiting place.
StartEmpty == /\ waiting + working < Limit
              /\ waiting' = waiting + 1 /\ working' = working
\* code: packages/hobkin/src/cli/hobkins.mjs:335
\* words: Start with a message reserves one working place.
StartTurn == /\ waiting + working < Limit
             /\ working' = working + 1 /\ waiting' = waiting
\* code: packages/hobkin/src/cli/hobkins.mjs:417
\* words: A waiting record starts a turn without reserving another place.
Say == /\ waiting > 0
       /\ waiting' = waiting - 1 /\ working' = working + 1
\* code: packages/hobkin/src/cli/hobkins.mjs:585
\* words: Completion returns a working record to waiting.
Finish == /\ working > 0
          /\ working' = working - 1 /\ waiting' = waiting + 1
\* code: packages/hobkin/src/cli/hobkins.mjs:597
\* words: Ending releases exactly one live place.
EndWaiting == /\ waiting > 0 /\ waiting' = waiting - 1 /\ working' = working
EndWorking == /\ working > 0 /\ working' = working - 1 /\ waiting' = waiting
\* words: Restart cuts off all working turns but retains their places.
\* code: packages/hobkin/src/cli/hobkins.mjs:278
Restart == /\ working > 0 /\ waiting' = waiting + working /\ working' = 0
\* words: These are the occupancy-changing actions.
Next == StartEmpty \/ StartTurn \/ Say \/ Finish \/ EndWaiting \/ EndWorking \/ Restart
\* words: Live records never exceed the admission limit.
Safe == Limit \in Nat /\ waiting \in Nat /\ working \in Nat /\ waiting + working <= Limit
THEOREM InitialSafety == Limit \in Nat /\ Init => Safe
BY SMT DEF Init, Safe
THEOREM PreserveSafety == Safe /\ Next => Safe'
<1>1. Safe /\ StartEmpty => Safe' BY SMT DEF Safe, StartEmpty
<1>2. Safe /\ StartTurn => Safe' BY SMT DEF Safe, StartTurn
<1>3. Safe /\ Say => Safe' BY SMT DEF Safe, Say
<1>4. Safe /\ Finish => Safe' BY SMT DEF Safe, Finish
<1>5. Safe /\ EndWaiting => Safe' BY SMT DEF Safe, EndWaiting
<1>6. Safe /\ EndWorking => Safe' BY SMT DEF Safe, EndWorking
<1>7. Safe /\ Restart => Safe' BY SMT DEF Safe, Restart
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next
====
