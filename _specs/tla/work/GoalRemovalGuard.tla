---- MODULE GoalRemovalGuard ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/work/goals.mjs, packages/hobkin/src/cli/work/commands.mjs
VARIABLES removed, matchingProject
vars == <<removed, matchingProject>>
\* words: Start with an observed goal that has not been removed.
Init == /\ removed = FALSE /\ matchingProject = TRUE
\* code: packages/hobkin/src/cli/work/goals.mjs:51
\* words: Removal is permanent in this model of the refusal guard.
Remove == /\ removed' = TRUE /\ UNCHANGED matchingProject
\* code: packages/hobkin/src/cli/work/commands.mjs:462
\* words: Observe a request naming the goal in its own project or another one.
Observe == /\ matchingProject' \in BOOLEAN /\ UNCHANGED removed
Next == Remove \/ Observe
\* words: A foreign or removed goal must be refused; no successful submission is modeled.
Refused == removed \/ ~matchingProject
\* words: Every removed goal and every foreign request is refused.
Safe == /\ removed \in BOOLEAN /\ matchingProject \in BOOLEAN
        /\ (removed => Refused) /\ (~matchingProject => Refused)
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Refused
THEOREM PreserveSafety == Safe /\ Next => Safe'
BY DEF Safe, Refused, Next, Remove, Observe
THEOREM RemovalIsPermanent == removed /\ Next => removed'
BY DEF Next, Remove, Observe
====
