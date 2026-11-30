---- MODULE WeekdayGrouping ----
EXTENDS TLAPS, FiniteSets
\* models: ui/src/features/routines/groups.ts, ui/src/features/routines/rules.ts
VARIABLES cadence, days
vars == <<cadence, days>>
\* words: The display accepts any known cadence and subset of weekdays.
Cadences == {"daily", "weekly", "monthly", "once", "annual"}
Weekdays == {1, 2, 3, 4, 5}
DaySets == SUBSET {0, 1, 2, 3, 4, 5, 6}
Init == cadence = "weekly" /\ days = {}
\* words: Reading a different routine changes only the input projection.
\* code: ui/src/features/routines/groups.ts:9
Observe == \/ /\ cadence' \in Cadences
              /\ UNCHANGED days
           \/ /\ days' \in DaySets
              /\ \E d \in {0, 1, 2, 3, 4, 5, 6}: days' = IF d \in days THEN days \ {d} ELSE days \cup {d}
              /\ UNCHANGED cadence
Next == Observe
Spec == Init /\ [][Next]_vars
\* words: Both list and keyboard use this display grouping without rewriting cadence.
Group == IF cadence = "weekly" /\ days = Weekdays THEN "daily" ELSE cadence
\* words: Only the exact workweek is reclassified, and the resulting group is known.
Safe == /\ cadence \in Cadences
        /\ days \in DaySets
        /\ Group \in Cadences
        /\ (cadence = "weekly" => ((Group = "daily") <=> (days = Weekdays)))
        /\ (cadence # "weekly" => Group = cadence)
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Group, Cadences, DaySets, Weekdays
THEOREM StepSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Observe, Group, Cadences, DaySets, Weekdays
====
