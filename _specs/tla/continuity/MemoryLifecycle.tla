---- MODULE MemoryLifecycle ----
\* models: packages/hobkin/src/cli/memories.mjs, packages/hobkin/src/cli/memory-window.mjs
VARIABLES current, kept, refused
vars == <<current, kept, refused>>

\* words: No active or forgotten memory exists initially.
Init == current = "none" /\ kept = "none" /\ refused = FALSE

\* code: packages/hobkin/src/cli/memories.mjs:750
\* words: A valid add creates the first version when its name is free.
Add == current = "none" /\ kept = "none"
       /\ current' = "v1" /\ kept' = kept /\ refused' = FALSE

\* code: packages/hobkin/src/cli/memories.mjs:804
\* words: A valid sequential change replaces the first version.
Change == current = "v1" /\ current' = "v2"
          /\ kept' = kept /\ refused' = FALSE

\* code: packages/hobkin/src/cli/memories.mjs:861
\* words: Forget moves the active version into recoverable storage.
Forget == current # "none" /\ kept = "none"
          /\ current' = "none" /\ kept' = current /\ refused' = FALSE

\* code: packages/hobkin/src/cli/memories.mjs:880
\* words: Undo forget restores the exact remembered version.
Restore == current = "none" /\ kept # "none"
           /\ current' = kept /\ kept' = "none" /\ refused' = FALSE

\* code: packages/hobkin/src/cli/memories.mjs:931
\* words: Undo of the original change succeeds only when its resulting version is still current.
UndoChange == /\ current' = IF current = "v2" THEN "v1" ELSE current
              /\ refused' = (current # "v2") /\ kept' = kept

\* code: packages/hobkin/src/cli/memories.mjs:927
\* words: Undo add forgets its original version, otherwise refuses without changing it.
UndoAdd == /\ current' = IF current = "v1" THEN "none" ELSE current
           /\ kept' = IF current = "v1" THEN current ELSE kept
           /\ refused' = (current # "v1")

\* words: Any one of these valid lifecycle operations may run next.
Next == Add \/ Change \/ Forget \/ Restore \/ UndoChange \/ UndoAdd

\* words: An active and recoverable version cannot coexist in this restricted lifecycle.
Exclusive == current = "none" \/ kept = "none"

THEOREM InitiallyExclusive == Init => Exclusive
BY DEF Init, Exclusive

THEOREM Preserved == Exclusive /\ Next => Exclusive'
BY DEF Exclusive, Next, Add, Change, Forget, Restore, UndoChange, UndoAdd

THEOREM StalePreserved == UndoChange /\ current # "v2" => current' = current /\ refused'
BY DEF UndoChange

THEOREM StaleAddPreserved == UndoAdd /\ current # "v1" => current' = current /\ refused'
BY DEF UndoAdd

THEOREM ExactRestore == Restore => current' = kept /\ kept' = "none"
BY DEF Restore
====
