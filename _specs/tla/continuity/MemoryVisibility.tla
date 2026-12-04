---- MODULE MemoryVisibility ----
\* models: packages/hobkin/src/cli/memories.mjs
VARIABLES restricted, listed, recalled
\* words: A shared memory may appear in both ordinary run views.
Init == restricted = FALSE /\ listed = TRUE /\ recalled = TRUE
\* code: packages/hobkin/src/cli/memories.mjs:1025
\* code: packages/hobkin/src/cli/memories.mjs:1106
\* words: The ordinary run's read views omit a restricted entry.
Observe == \E r \in BOOLEAN : restricted' = r /\ listed' = ~r /\ recalled' = ~r
\* words: Neither view exposes a restricted entry.
Safe == restricted => ~listed /\ ~recalled
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM ObserveSafe == Observe => Safe'
BY DEF Observe, Safe
====
