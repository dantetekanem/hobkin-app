---- MODULE MemorySuggestion ----
\* models: packages/hobkin/src/cli/inbox.mjs
VARIABLES pending, count, stored
\* words: The fixed suggestion key has no pending entry or stored memory initially.
Init == pending = FALSE /\ count = 0 /\ stored = FALSE
\* code: packages/hobkin/src/cli/inbox.mjs:289
\* words: Submitting this key creates one pending entry, or reuses the existing one.
Suggest == pending' = TRUE /\ count' = 1 /\ UNCHANGED stored
\* code: packages/hobkin/src/cli/inbox.mjs:280
\* words: Acknowledgment removes it from the pending view without filing a memory.
Heard == pending /\ pending' = FALSE /\ count' = 0 /\ UNCHANGED stored
Next == Suggest \/ Heard
\* words: A pending key appears once and suggesting alone does not create a memory.
Safe == /\ count = (IF pending THEN 1 ELSE 0) /\ ~stored
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Suggest, Heard
THEOREM Reuse == Suggest /\ pending => count' = 1 /\ UNCHANGED stored
BY DEF Suggest
====
