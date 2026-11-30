---- MODULE PathClassification ----
\* models: ui/src/features/viewer/paths.ts
EXTENDS TLAPS
VARIABLES kind, linked, prose
Kinds == {"absolute", "macFolder", "home", "relative", "network", "anchor"}
\* words: An explicit destination counts as a file only for absolute and home paths.
Local(k) == k \in {"absolute", "macFolder", "home"}
\* words: Running text recognizes only home paths and named top-level Mac folders.
ProseLocal(k) == k \in {"macFolder", "home"}
\* words: Initially there is no file link.
Init == /\ kind = "anchor" /\ linked = FALSE /\ prose = FALSE
\* code: ui/src/features/viewer/paths.ts:35
\* words: Classify a new destination without opening it.
Classify == /\ kind' \in Kinds /\ linked' = Local(kind') /\ prose' = FALSE
\* code: ui/src/features/viewer/paths.ts:21
\* words: Detect a path in a fragment of running text.
ClassifyProse == /\ kind' \in Kinds /\ linked' = ProseLocal(kind') /\ prose' = TRUE
Next == Classify \/ ClassifyProse
\* words: Network, relative and anchor destinations never become file links.
Safe == /\ (linked => Local(kind))
        /\ (prose /\ linked => ProseLocal(kind))
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Next => Safe'
BY SMT DEF Next, Classify, ClassifyProse, Safe, Local, ProseLocal
====
