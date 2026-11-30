---- MODULE MemoryValidation ----
\* models: packages/hobkin/src/cli/memories.mjs, packages/hobkin/src/cli/memory-window.mjs
VARIABLES classified, saved, exists
\* words: No memory has been accepted before the first attempt.
Init == classified = TRUE /\ saved = FALSE /\ exists = FALSE
\* code: packages/hobkin/src/cli/memories.mjs:785
\* words: On a fresh store, a classified secret is refused rather than saved.
Attempt == \E c \in BOOLEAN : classified' = c /\ saved' = ~c /\ exists' = ~c
\* words: The classified input is not persisted as a new memory.
Safe == classified => ~saved /\ ~exists
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM AttemptSafe == Attempt => Safe'
BY DEF Attempt, Safe
====
