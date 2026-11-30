---- MODULE ReviewZoneRename ----
\* models: packages/change-review/src/reshape.ts, packages/change-review/src/model.ts
EXTENDS TLAPS
VARIABLES label, zone, unit, level, refused
vars == <<label, zone, unit, level, refused>>
\* words: A part has an original zone, unit and review level; its label may be changed.
Init == label = "original" /\ zone = "a" /\ unit = "u" /\ level \in {"safe", "mid", "high"} /\ refused = FALSE
\* code: packages/change-review/src/reshape.ts:326
\* words: Renaming a known zone changes only its displayed words.
Rename == label' = "renamed" /\ refused' = FALSE /\ UNCHANGED <<zone, unit, level>>
\* code: packages/change-review/src/reshape.ts:327
\* words: A name for an unknown zone is refused without moving its parts.
Unknown == refused' = TRUE /\ UNCHANGED <<label, zone, unit, level>>
\* words: The isolated zone operation either renames or refuses.
Next == Rename \/ Unknown
\* words: The part retains its original membership and a valid review level.
Safe == zone = "a" /\ unit = "u" /\ level \in {"safe", "mid", "high"} /\ label \in {"original", "renamed"} /\ refused \in BOOLEAN
\* words: The model begins with the original zone and permits isolated rename operations.
Spec == Init /\ [][Next]_vars
\* words: Every initial state satisfies the membership invariant.
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
\* words: All zone operations preserve membership and the review level.
THEOREM Preservation == Safe /\ Next => Safe' /\ level' = level
BY SMT DEF Safe, Next, Rename, Unknown
\* words: A rename preserves the neighboring model-review level floor, whatever its checked result.
THEOREM JointFloor == Next /\ level \in {"safe", "mid"} => level' \in {"safe", "mid"}
BY SMT DEF Next, Rename, Unknown
====
