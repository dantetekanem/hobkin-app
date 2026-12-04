---- MODULE MemoryExtensionChoice ----
\* models: packages/hobkin/src/cli/harnesses.mjs, packages/hobkin/src/cli/pi-extensions.mjs
VARIABLES shared, legacy, own
\* words: Without shared memory, the two installed enabled extensions are selected.
Init == shared = FALSE /\ legacy = TRUE /\ own = TRUE
\* code: packages/hobkin/src/cli/harnesses.mjs:226
\* words: A run receiving shared memory selects its other extension but not the duplicate memory extension.
Select == \E s \in BOOLEAN : shared' = s /\ legacy' = ~s /\ own' = TRUE
\* words: A run uses one memory source without losing its other enabled extension.
Safe == /\ legacy = ~shared /\ own
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM SelectSafe == Select => Safe'
BY DEF Select, Safe
====
