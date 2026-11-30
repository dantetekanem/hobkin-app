---- MODULE MemoryIndexExpiry ----
EXTENDS Naturals
\* models: packages/hobkin/src/cli/memories.mjs
VARIABLES until, today, listed, recalled
\* words: Zero stands for an undated memory; positive days are ordered.
Days == 1..3
\* words: Initially an undated memory is available in both views.
Init == until = 0 /\ today = 1 /\ listed = TRUE /\ recalled = TRUE
\* code: packages/hobkin/src/cli/memories.mjs:173
\* code: packages/hobkin/src/cli/memories.mjs:1047
\* words: A snapshot omits a passed day, while recall by exact name still finds it.
Observe == \E u \in 0..3, d \in Days :
  /\ until' = u /\ today' = d
  /\ listed' = (u = 0 \/ u >= d) /\ recalled' = TRUE
\* words: A memory remains recallable even after its index day passes.
Safe == /\ listed = (until = 0 \/ until >= today) /\ recalled
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM ObserveSafe == Observe => Safe'
BY DEF Observe, Safe
====
