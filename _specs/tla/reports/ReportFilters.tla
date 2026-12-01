---- MODULE ReportFilters ----
\* models: ui/src/features/reports/inbox.ts, ui/src/features/reports/store.ts
EXTENDS TLC
VARIABLES kind, matches, shown
vars == <<kind, matches, shown>>
Reports == {"scheduled", "done"}
Kinds == Reports \cup {"all"}
\* words: Each kind admits its own reports, and all admits both.
ByKind(k) == IF k = "all" THEN Reports ELSE {k}
\* words: The list starts with no narrowing.
Init == /\ kind = "all" /\ matches = Reports /\ shown = Reports
\* code: ui/src/features/reports/inbox.ts:43
\* code: ui/src/features/reports/store.ts:101
\* words: Changing kind recomputes the intersection with the current title matches.
ChooseKind == \E k \in Kinds: /\ kind' = k /\ UNCHANGED matches /\ shown' = ByKind(k) \cap matches
\* code: ui/src/features/reports/inbox.ts:43
\* code: ui/src/features/reports/store.ts:102
\* words: Changing the title recomputes the intersection with the current kind.
ChooseTitle == \E m \in SUBSET Reports: /\ matches' = m /\ UNCHANGED kind /\ shown' = ByKind(kind) \cap m
\* words: Either filter can change independently.
Next == ChooseKind \/ ChooseTitle
\* words: Visible reports match both filters and no others.
Exact == /\ kind \in Kinds /\ matches \subseteq Reports /\ shown = ByKind(kind) \cap matches
\* words: Filtering begins with all reports and follows each selection.
Spec == Init /\ [][Next]_vars
THEOREM InitExact == Init => Exact
BY DEF Init, Exact, ByKind, Kinds, Reports
THEOREM StepExact == Exact /\ [Next]_vars => Exact'
BY DEF Exact, Next, ChooseKind, ChooseTitle, ByKind, Kinds, Reports, vars
====
