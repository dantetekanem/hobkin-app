---- MODULE ReviewGraphPositions ----
\* models: ui/src/features/review/state/memory.ts
EXTENDS TLAPS
VARIABLES across, down
vars == <<across, down>>
\* words: One node has no saved position on either orientation initially.
Init == across = FALSE /\ down = FALSE
\* code: ui/src/features/review/state/memory.ts:343
\* words: A move across records a position only in that orientation.
MoveAcross == across' = TRUE /\ UNCHANGED down
\* code: ui/src/features/review/state/memory.ts:343
\* words: A move down records a position only in that orientation.
MoveDown == down' = TRUE /\ UNCHANGED across
\* code: ui/src/features/review/state/memory.ts:349
\* words: Reset forgets both positions.
Reset == across' = FALSE /\ down' = FALSE
\* words: These are the bounded position updates.
Next == MoveAcross \/ MoveDown \/ Reset
\* words: Both orientations retain independent presence bits.
Typed == across \in BOOLEAN /\ down \in BOOLEAN
\* words: The position model starts empty and permits only the named updates.
Spec == Init /\ [][Next]_vars
\* words: Moving across never changes the down position.
THEOREM AcrossIsolation == MoveAcross => down' = down
BY DEF MoveAcross
\* words: Moving down never changes the across position.
THEOREM DownIsolation == MoveDown => across' = across
BY DEF MoveDown
\* words: Reset clears both positions.
THEOREM ResetBoth == Reset => across' = FALSE /\ down' = FALSE
BY DEF Reset
\* words: All updates preserve the presence-bit type.
THEOREM Preservation == Typed /\ Next => Typed'
BY SMT DEF Typed, Next, MoveAcross, MoveDown, Reset
====
