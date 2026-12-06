---- MODULE LaunchWatch ----
\* models: packages/hobkin/src/cli/work/launches.mjs, packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/unmerged.mjs, packages/hobkin/src/cli/work/signals.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs
\* words: One merged code change advances through push, live observation and the end of its watch.
EXTENDS Naturals
VARIABLES stage, exposed, clean, outcome
\* words: These values form the complete modeled state.
vars == <<stage, exposed, clean, outcome>>

\* words: Start at the opening of a watch on a locally merged code change.
Init == stage="merged" /\ exposed = FALSE /\ clean = FALSE /\ outcome="open"

\* words: Seeing the commit on the tracking branch moves the launch to pushed.
\* code: packages/hobkin/src/cli/work/launches.mjs:227
Push == stage="merged" /\ stage'="pushed" /\ UNCHANGED <<exposed,clean,outcome>>

\* words: A positive deployment reading can mark a pushed commit live.
\* code: packages/hobkin/src/cli/work/launches.mjs:314
Live == stage="pushed" /\ stage'="live" /\ UNCHANGED <<exposed,clean,outcome>>

\* words: At least one observed request makes exposure nonzero.
\* code: packages/hobkin/src/cli/work/launches.mjs:316
Exercise == stage \in {"pushed","live"} /\ ~exposed /\ exposed'=TRUE /\ UNCHANGED <<stage,clean,outcome>>

\* words: At the watch limit a reachable, clean reading plus exposure earns held; a gap or no exposure earns no credit.
\* code: packages/hobkin/src/cli/work/launches.mjs:151
CloseWatched == stage \in {"pushed","live"} /\ stage'="closed" /\ clean' \in BOOLEAN /\ outcome' = (IF clean' /\ exposed THEN "held" ELSE "unexercised") /\ UNCHANGED exposed

\* words: An unwatched non-documentation change can close quietly on a clean read after its window.
\* code: packages/hobkin/src/cli/work/launches.mjs:150
Quiet == stage \in {"pushed","live"} /\ stage'="closed" /\ clean'=TRUE /\ outcome'="quiet" /\ UNCHANGED exposed

\* words: A user report or observed revert records trouble, including after a quiet close.
\* code: packages/hobkin/src/cli/work/launches.mjs:208
Trouble == outcome # "trouble" /\ stage'="closed" /\ outcome'="trouble" /\ UNCHANGED <<exposed,clean>>

\* words: Model one watch, not the independent deployment or fix jobs.
Next == Push \/ Live \/ Exercise \/ CloseWatched \/ Quiet \/ Trouble

\* words: The launch has a valid phase, two observations, and one outcome.
TypeOK == stage \in {"merged","pushed","live","closed"} /\ exposed \in BOOLEAN /\ clean \in BOOLEAN /\ outcome \in {"open","held","unexercised","quiet","trouble"}

\* words: A held outcome needs exposure plus a clean reading; a reported outcome always closes the watch.
HeldHasEvidence == (outcome="held" => (exposed /\ clean)) /\ (stage="closed" <=> outcome # "open")

\* words: In this slice only a launch already marked trouble has no possible next update.
OnlyTroubleStops == (~ENABLED Next) => outcome="trouble"
====
