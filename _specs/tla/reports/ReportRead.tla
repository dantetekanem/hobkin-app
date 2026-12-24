---- MODULE ReportRead ----
\* models: ui/src/features/reports/inbox.ts
EXTENDS TLC
VARIABLE read
Reports == {"a", "b"}
\* words: Neither report has been read yet.
Init == read = {}
\* code: ui/src/features/reports/inbox.ts:132
\* words: Opening an existing report adds its identity to the read set.
Open == \E id \in Reports: read' = read \cup {id}
\* code: ui/src/features/reports/inbox.ts:149
\* words: Marking all listed reports read adds every listed identity to the read set.
ReadAll == read' = read \cup Reports
\* code: ui/src/features/reports/inbox.ts:133
\* words: Opening an absent report does not change the read set.
Absent == UNCHANGED read
\* words: A reader opens reports, marks all read, or leaves the set unchanged.
Next == Open \/ ReadAll \/ Absent
\* words: Only existing reports can become read in this fixed snapshot.
Typed == read \subseteq Reports
\* words: Reading never makes another report unread.
Monotone == read \subseteq read'
\* words: The system starts unread and follows reader actions.
Spec == Init /\ [][Next]_read
THEOREM InitTyped == Init => Typed
BY DEF Init, Typed, Reports
THEOREM StepTyped == Typed /\ [Next]_read => Typed'
BY DEF Typed, Next, Open, ReadAll, Absent, Reports
THEOREM StepMonotone == [Next]_read => Monotone
BY DEF Next, Open, ReadAll, Absent, Monotone, Reports
====
