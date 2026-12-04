---- MODULE MemorySample ----
\* models: ui/src/features/memory/sample-host.ts
VARIABLES first, second
\* words: Two sample instances start from the same seed.
Init == first = "seed" /\ second = "seed"
\* code: ui/src/features/memory/sample-host.ts:67
\* words: An add changes the first instance only.
AddFirst == first = "seed" /\ first' = "added" /\ UNCHANGED second
\* words: An add changes the second instance only.
AddSecond == second = "seed" /\ second' = "added" /\ UNCHANGED first
\* code: ui/src/features/memory/sample-host.ts:32
\* words: Recreating an instance restores its seed.
ReloadFirst == first' = "seed" /\ UNCHANGED second
ReloadSecond == second' = "seed" /\ UNCHANGED first
Next == AddFirst \/ AddSecond \/ ReloadFirst \/ ReloadSecond
\* words: Each instance independently contains the seed or the seed with an addition.
Safe == /\ first \in {"seed", "added"} /\ second \in {"seed", "added"}
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, AddFirst, AddSecond, ReloadFirst, ReloadSecond
THEOREM FirstIsolated == (AddFirst \/ ReloadFirst) => second' = second
BY DEF AddFirst, ReloadFirst
THEOREM SecondIsolated == (AddSecond \/ ReloadSecond) => first' = first
BY DEF AddSecond, ReloadSecond
====
