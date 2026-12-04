---- MODULE StoryNavigation ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES source, gone, destination
\* words: Three fixed display positions and one sentinel for the end.
Positions == 0..2
\* words: Scan forward from the displayed position, ignoring unavailable rows.
Following(s, g) == IF s = 0 /\ 1 \notin g THEN 1
                   ELSE IF s < 2 /\ 2 \notin g THEN 2 ELSE 3
\* words: Start with the last position and no further row.
Init == source = 2 /\ gone = {} /\ destination = 3
\* code: ui/src/features/work/review-story.ts:78
\* words: Observe the pure next-position projection with any availability mask.
Observe == source' \in Positions /\ gone' \in SUBSET Positions
           /\ destination' = Following(source', gone')
\* words: A new projection can be observed independently.
Next == Observe
\* words: A returned position is later and available, with no available position skipped; the sentinel means no later row exists.
Correct == /\ source \in Positions /\ gone \subseteq Positions
           /\ destination \in 1..3 /\ source < destination
           /\ (destination < 3 => destination \notin gone)
           /\ \A i \in Positions: (source < i /\ i < destination) => i \in gone
vars == <<source, gone, destination>>
\* words: The pure projection can refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Positions
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, Following, Positions, vars
====
