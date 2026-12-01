---- MODULE ReportVisibility ----
\* models: host/src/state-sync.ts, ui/src/features/reports/store.ts, shared/reports/nothing-new.ts
EXTENDS TLC
VARIABLE wire, visible
vars == <<wire, visible>>
Reports == {"finding", "nothing"}
Nothing == {"nothing"}
\* words: Only reports with findings belong in the projected inventory.
Project(rows) == rows \ Nothing
\* words: Initially neither boundary has published reports.
Init == wire = {} /\ visible = {}
\* code: host/src/state-sync.ts:95
\* words: The host publishes a filtered inventory from any subset of the fixture reports.
Publish == \E rows \in SUBSET Reports: /\ wire' = Project(rows) /\ UNCHANGED visible
\* code: ui/src/features/reports/store.ts:175
\* words: The reports screen filters the published inventory again.
Display == visible' = Project(wire) /\ UNCHANGED wire
\* words: Publication and display may happen independently.
Next == Publish \/ Display
\* words: Neither projection contains reports with nothing new.
Joint == /\ wire \subseteq Reports \ Nothing /\ visible \subseteq Reports \ Nothing
\* words: The two boundaries start empty and follow their own transitions.
Spec == Init /\ [][Next]_vars
THEOREM InitJoint == Init => Joint
BY DEF Init, Joint, Reports, Nothing
THEOREM StepJoint == Joint /\ [Next]_vars => Joint'
BY DEF Joint, Next, Publish, Display, Project, vars, Reports, Nothing
THEOREM StableProjection == \A rows \in SUBSET Reports: Project(Project(rows)) = Project(rows)
BY DEF Project
====
