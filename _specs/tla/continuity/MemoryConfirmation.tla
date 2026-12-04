---- MODULE MemoryConfirmation ----
\* models: packages/hobkin/src/cli/memories.mjs, packages/hobkin/src/cli/memory-window.mjs
VARIABLES unconfirmed, kept
\* words: Another session's new memory starts unconfirmed.
Init == unconfirmed = TRUE /\ kept = FALSE
\* code: packages/hobkin/src/cli/memories.mjs:829
\* words: An ordinary edit preserves confirmation status.
Edit == UNCHANGED <<unconfirmed, kept>>
\* code: packages/hobkin/src/cli/memory-window.mjs:60
\* words: A successful authorized keep clears the unconfirmed flag.
Keep == unconfirmed /\ unconfirmed' = FALSE /\ kept' = TRUE
Next == Edit \/ Keep
\* words: Confirmation follows a keep, never an ordinary edit.
Safe == unconfirmed = ~kept
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Edit, Keep
THEOREM EditPreserves == Edit => unconfirmed' = unconfirmed
BY DEF Edit
====
