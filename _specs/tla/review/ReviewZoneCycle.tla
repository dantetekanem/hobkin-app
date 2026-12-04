---- MODULE ReviewZoneCycle ----
\* models: shared/review/zones.ts
EXTENDS FiniteSets, TLAPS
VARIABLES placed
vars == <<placed>>
\* words: Two joined zones form a cycle; a third zone is disconnected.
Zones == {"a", "b", "lone"}
\* words: No zone has been emitted initially.
Init == placed = {}
\* code: shared/review/zones.ts:60
\* words: Either joined zone may break the cycle according to the input tie key.
Break == placed = {} /\ \E z \in {"a", "b"}: placed' = {z}
\* code: shared/review/zones.ts:60
\* words: The remaining joined zone follows the first.
Follow == placed \in {{"a"}, {"b"}} /\ placed' = {"a", "b"}
\* code: shared/review/zones.ts:108
\* words: The disconnected zone follows both joined zones.
Lone == placed = {"a", "b"} /\ placed' = Zones
\* words: A completed order stays complete.
Finish == placed = Zones /\ UNCHANGED placed
\* words: Order joined zones before disconnected ones.
Next == Break \/ Follow \/ Lone \/ Finish
\* words: Only known zones are emitted and the disconnected zone never precedes joined zones.
Safe == /\ placed \subseteq Zones
        /\ ("lone" \in placed => {"a", "b"} \subseteq placed)
\* words: The bounded ordering starts empty.
Spec == Init /\ [][Next]_vars
\* words: The initial state satisfies the ordering invariant.
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, Zones
\* words: Every append preserves the invariant and retains all previously placed zones.
THEOREM Preservation == Safe /\ Next => Safe' /\ placed \subseteq placed'
BY SMT DEF Safe, Zones, Next, Break, Follow, Lone, Finish
====
