---- MODULE DeployHandoffState ----
\* models: packages/hobkin/src/cli/work/deploys.mjs, packages/hobkin/src/cli/work/after-merge.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/deploy-candidate.mjs, packages/hobkin/src/cli/work/pre-deploy-check.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs, packages/hobkin/src/cli/decisions.mjs
\* words: A queued deployment, a job handed to the main agent, and confirmed live work are different states.
EXTENDS Naturals
VARIABLES stage, handed, liveRead, last
\* words: These values form the complete modeled state.
vars == <<stage, handed, liveRead, last>>

\* words: A merged change waiting for deployment has no handoff or live observation.
Init == stage="waiting" /\ handed=FALSE /\ liveRead=FALSE /\ last="merge"

\* words: An exact verified proposal moves waiting work to deploying, not live.
\* code: packages/hobkin/src/cli/work/deploys.mjs:146
Confirm == stage \in {"waiting","regressed"} /\ stage'="deploying" /\ handed'=FALSE /\ liveRead'=FALSE /\ last'="confirm"

\* words: The recorded decision still matches and the job is handed on.
\* code: packages/hobkin/src/cli/work/deploys.mjs:252
Deliver == stage="deploying" /\ ~handed /\ handed'=TRUE /\ last'="deliver" /\ UNCHANGED <<stage,liveRead>>

\* words: An incomplete or changed handoff is returned for a fresh decision.
\* code: packages/hobkin/src/cli/work/deploys.mjs:248
Return == stage="deploying" /\ ~handed /\ stage'="waiting" /\ last'="return" /\ UNCHANGED <<handed,liveRead>>

\* words: A direct deployment request from the user records an immediate handoff.
\* code: packages/hobkin/src/cli/work/deploys.mjs:201
UserHandoff == stage \in {"waiting","regressed"} /\ stage'="deploying" /\ handed'=TRUE /\ liveRead'=FALSE /\ last'="direct"

\* words: Positive live evidence plus the required monitoring outcome records live.
\* code: packages/hobkin/src/cli/work/deploys.mjs:291
AcceptLive == stage="deploying" /\ stage'="live" /\ liveRead'=TRUE /\ last'="live" /\ UNCHANGED handed

\* words: A confirmed regression is recorded as such rather than as a successful deployment.
\* code: packages/hobkin/src/cli/work/deploys.mjs:290
Regression == stage="deploying" /\ stage'="regressed" /\ liveRead'=TRUE /\ last'="regression" /\ UNCHANGED handed

\* words: Consider the handoff and downstream evidence, not actual network operations or production changes.
Next == Confirm \/ Deliver \/ Return \/ UserHandoff \/ AcceptLive \/ Regression

\* words: The durable state and the handoff and observation bits are well formed.
TypeOK == stage \in {"waiting","deploying","live","regressed"} /\ handed \in BOOLEAN /\ liveRead \in BOOLEAN /\ last \in {"merge","confirm","deliver","return","direct","live","regression"}

\* words: Receiving a job is not evidence of going live; a terminal observation must be distinguishable.
HandoffNotLive == (stage \in {"live","regressed"}) <=> liveRead
====
