---- MODULE ReviewZoneOrder ----
\* models: shared/review/zones.ts
EXTENDS FiniteSets, TLAPS
VARIABLES placed
vars == <<placed>>
\* words: A bounded acyclic request passes entry, subject and its test in that order.
Zones == {"entry", "subject", "test"}
\* words: Initially no zones have been ordered.
Init == placed = {}
\* code: shared/review/zones.ts:60
\* words: The entry is available before its subject.
Entry == "entry" \notin placed /\ placed' = placed \cup {"entry"}
\* code: shared/review/zones.ts:60
\* words: The subject can follow its entry once.
Subject == "entry" \in placed /\ "subject" \notin placed /\ placed' = placed \cup {"subject"}
\* code: shared/review/zones.ts:125
\* words: The mirrored test follows its subject once.
Test == "subject" \in placed /\ "test" \notin placed /\ placed' = placed \cup {"test"}
\* code: shared/review/zones.ts:130
\* words: A complete order retains all three zones.
Finish == placed = Zones /\ UNCHANGED placed
\* words: Order the bounded request and its mirrored test.
Next == Entry \/ Subject \/ Test \/ Finish
\* words: Every placed zone belongs to the graph and its predecessor has already been placed.
Safe == /\ placed \subseteq Zones
        /\ ("subject" \in placed => "entry" \in placed)
        /\ ("test" \in placed => "subject" \in placed)
\* words: The bounded order starts empty and follows predecessor rules.
Spec == Init /\ [][Next]_vars
\* words: An empty order satisfies the predecessor invariant.
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, Zones
\* words: Appending a zone preserves the predecessor invariant.
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Zones, Next, Entry, Subject, Test, Finish
====
