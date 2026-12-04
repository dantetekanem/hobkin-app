---- MODULE ReviewZonePositions ----
\* models: ui/src/features/review/graph/focus.ts, ui/src/features/review/state/memory.ts
EXTENDS TLAPS
VARIABLES subject, testCard, way, across, down
vars == <<subject, testCard, way, across, down>>
F == INSTANCE ReviewZoneFold
P == INSTANCE ReviewGraphPositions
\* words: Start with unfolded cards and no saved positions.
Init == F!Init /\ P!Init
\* code: ui/src/features/review/graph/focus.ts:258
\* words: Explicit folding changes the projection, not saved position presence.
FoldStep == F!Next /\ UNCHANGED <<across, down>>
\* code: ui/src/features/review/state/memory.ts:343
\* words: Saving or resetting positions does not change the explicit fold projection.
PositionStep == P!Next /\ UNCHANGED <<subject, testCard, way>>
\* words: The bounded graph permits interleaved independent operations.
Next == FoldStep \/ PositionStep
\* words: Both the grouping and the position-presence invariants hold.
Safe == F!Safe /\ P!Typed
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY F!Initial, SMT DEF Init, Safe, P!Init, P!Typed
THEOREM FoldPreserves == Safe /\ FoldStep => Safe'
BY F!Preservation, SMT DEF Safe, FoldStep, P!Typed
THEOREM PositionPreserves == Safe /\ PositionStep => Safe'
BY P!Preservation, SMT DEF Safe, PositionStep, F!Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY FoldPreserves, PositionPreserves DEF Next
====
