---- MODULE ReviewZoneFloor ----
\* models: packages/change-review/src/reshape.ts, packages/change-review/src/floor.ts, packages/change-review/src/pipeline.ts
EXTENDS TLAPS
VARIABLES label, zone, unit, level, renameRefused, result, critical, refused
vars == <<label, zone, unit, level, renameRefused, result, critical, refused>>
R == INSTANCE ReviewZoneRename WITH refused <- renameRefused
M == INSTANCE ModelReviewLevel
\* words: Both models start with the same level and independent refusal flags.
Init == R!Init /\ M!Init
\* code: packages/change-review/src/reshape.ts:326
\* words: A zone-only operation leaves the check evidence unchanged.
RenameStep == R!Next /\ UNCHANGED <<result, critical, refused>>
\* code: packages/change-review/src/floor.ts:35
\* code: packages/change-review/src/pipeline.ts:928
\* words: A check or rejected rating leaves the zone membership and label unchanged.
CheckStep == M!Next /\ UNCHANGED <<label, zone, unit, renameRefused>>
\* words: Either bounded operation may occur, but they do not run simultaneously.
Next == RenameStep \/ CheckStep
\* words: Membership and the checker-dependent level floor both hold.
Safe == R!Safe /\ M!Safety
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY R!Initial, M!InitialSafety DEF Init, Safe
THEOREM RenamePreserves == Safe /\ RenameStep => Safe'
BY R!Preservation, SMT DEF Safe, RenameStep, M!Safety, M!Results
THEOREM CheckPreserves == Safe /\ CheckStep => Safe'
BY M!PreserveSafety, SMT DEF Safe, CheckStep, R!Safe, M!Safety, M!Results, M!vars
THEOREM Preservation == Safe /\ Next => Safe'
BY RenamePreserves, CheckPreserves DEF Next
====
