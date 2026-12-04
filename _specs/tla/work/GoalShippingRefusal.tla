---- MODULE GoalShippingRefusal ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/commands.mjs
VARIABLES kind, setting, artifact, refusal

\* words: A goal starts without a shipping setting or branch artifact.
Init == /\ kind = "goal" /\ setting = FALSE /\ artifact = FALSE /\ refusal = "none"

\* code: packages/hobkin/src/cli/work/store.mjs:638
\* words: A goal refuses a request to set its pull request mode.
RefusePR == /\ kind = "goal" /\ refusal' = "pr" /\ UNCHANGED <<kind, setting, artifact>>

\* code: packages/hobkin/src/cli/work/store.mjs:646
\* words: A goal refuses a request to pick up issues.
RefuseIssues == /\ kind = "goal" /\ refusal' = "issues" /\ UNCHANGED <<kind, setting, artifact>>

\* code: packages/hobkin/src/cli/work/commands.mjs:458
\* words: A goal refuses a branch or pull request artifact on a step.
RefuseArtifact == /\ kind = "goal" /\ refusal' = "artifact" /\ UNCHANGED <<kind, setting, artifact>>

\* words: The model admits only these rejected requests, not shipping behavior.
Next == RefusePR \/ RefuseIssues \/ RefuseArtifact

\* words: The goal remains free of shipping settings and artifacts.
Safety == kind = "goal" /\ ~setting /\ ~artifact

\* words: The initial record has no shipping data.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: Each refusal preserves that isolation.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, RefusePR, RefuseIssues, RefuseArtifact
====
