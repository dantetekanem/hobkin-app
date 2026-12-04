---- MODULE GoalPauseGuard ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/work/plan.mjs
VARIABLES projectPaused, goalPaused, held
vars == <<projectPaused, goalPaused, held>>
\* words: Begin with both pause safeguards observed.
Init == /\ projectPaused = TRUE /\ goalPaused = TRUE /\ held = TRUE
\* code: packages/hobkin/src/cli/work/plan.mjs:380
\* words: Observe one or both pause safeguards; no unpaused execution is represented.
Observe == /\ projectPaused' \in BOOLEAN /\ goalPaused' \in BOOLEAN
           /\ (projectPaused' \/ goalPaused')
           /\ held' = (projectPaused' \/ goalPaused')
Next == Observe
\* words: An observed pause must keep the plan's hold in place.
Safe == /\ projectPaused \in BOOLEAN /\ goalPaused \in BOOLEAN
        /\ held = TRUE
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe
THEOREM PreserveSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Observe
====
