---- MODULE PathClassification ----
\* models: ui/src/features/viewer/paths.ts
EXTENDS TLAPS
VARIABLES kind, linked
Kinds == {"absolute", "home", "relative", "network", "anchor"}
\* words: An explicit destination counts as a file only for absolute and home paths.
Local(k) == k \in {"absolute", "home"}
\* words: Initially there is no file link.
Init == /\ kind = "anchor" /\ linked = FALSE
\* code: ui/src/features/viewer/paths.ts:35
\* words: Classify a new destination without opening it.
Classify == /\ kind' \in Kinds /\ linked' = Local(kind')
Next == Classify
\* words: Network, relative and anchor destinations never become file links.
Safe == linked => kind \in {"absolute", "home"}
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Next => Safe'
BY DEF Next, Classify, Safe, Local
====
