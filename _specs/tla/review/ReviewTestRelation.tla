---- MODULE ReviewTestRelation ----
\* models: packages/change-review/src/node-tests.ts, ui/src/features/review/story/node-tests.ts
EXTENDS TLAPS
VARIABLES relation, receipt, group
vars == <<relation, receipt, group>>
\* words: One test is classified by the engine and has a local result, if any.
Init == /\ relation \in {"before", "added", "edited", "removed"}
        /\ receipt \in {"passed", "failed", "not-run", "absent"}
        /\ (relation = "removed" => receipt = "absent")
        /\ group = "pending"
\* code: ui/src/features/review/story/node-tests.ts:62
\* words: An unchanged test goes into the before group.
Before == relation = "before" /\ group' = "before" /\ UNCHANGED <<relation, receipt>>
\* code: ui/src/features/review/story/node-tests.ts:62
\* words: Added and edited tests share the changed group.
Changed == relation \in {"added", "edited"} /\ group' = "changed" /\ UNCHANGED <<relation, receipt>>
\* code: ui/src/features/review/story/node-tests.ts:62
\* words: A removed test is shown separately without inventing a result.
Removed == relation = "removed" /\ group' = "removed" /\ UNCHANGED <<relation, receipt>>
\* words: The view groups a test using its relation alone.
Next == Before \/ Changed \/ Removed
\* words: The group matches its relation, and removed tests have no engine result.
Safe == /\ relation \in {"before", "added", "edited", "removed"}
        /\ receipt \in {"passed", "failed", "not-run", "absent"}
        /\ group \in {"pending", "before", "changed", "removed"}
        /\ (group = "before" => relation = "before")
        /\ (group = "changed" => relation \in {"added", "edited"})
        /\ (group = "removed" => relation = "removed")
        /\ (relation = "removed" => receipt = "absent")
\* words: Start from engine facts and permit only grouping.
Spec == Init /\ [][Next]_vars
\* words: The engine input satisfies the boundary assumption before grouping.
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
\* words: Every view grouping preserves the engine relation and receipt and matches the group.
THEOREM Preservation == Safe /\ Next => Safe' /\ relation' = relation /\ receipt' = receipt
BY SMT DEF Safe, Next, Before, Changed, Removed
====
