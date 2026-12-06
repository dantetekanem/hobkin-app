---- MODULE ProjectEnrollment ----
\* models: packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/watcher.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/names.mjs, shared/protocol/work.ts, host/src/work.ts, host/src/setup-work.ts, ui/src/features/work/projects.ts
\* words: Discovery proposes projects; an explicit choice determines what Work enrolls.
EXTENDS Naturals
VARIABLES state, last, wasDropped
\* words: These values form the complete modeled state.
vars == <<state, last, wasDropped>>

\* words: No project is registered.
Init == state = "absent" /\ last = "none" /\ wasDropped = FALSE

\* words: Ordinary discovery creates or refreshes a proposal without resurrecting a rejected project.
\* code: packages/hobkin/src/cli/work/store.mjs:704
Offer == state \in {"absent","proposed"} /\ state' = "proposed" /\ last' = "offer" /\ wasDropped' = FALSE

\* words: Renewed activity lets the watcher reoffer a skipped project.
\* code: packages/hobkin/src/cli/work/store.mjs:706
Reoffer == state = "skipped" /\ state' = "proposed" /\ last' = "watcher" /\ wasDropped' = FALSE

\* words: A user can choose a known project or a valid local folder.
\* code: packages/hobkin/src/cli/work/store.mjs:723
Choose == state' = "chosen" /\ last' = "choose" /\ wasDropped' = (state = "dropped")

\* words: Skipping records the choice for a known project.
\* code: packages/hobkin/src/cli/work/store.mjs:734
Skip == state # "absent" /\ state' = "skipped" /\ last' = "skip" /\ wasDropped' = (state = "dropped")

\* words: Dropping keeps the record but takes it out of active work.
\* code: packages/hobkin/src/cli/work/store.mjs:735
Drop == state # "absent" /\ state' = "dropped" /\ last' = "drop" /\ wasDropped' = (state = "dropped")

\* words: Consider discovery, re-offer, and the user's choices.
Next == Offer \/ Reoffer \/ Choose \/ Skip \/ Drop

\* words: The stored enrollment and last action are known.
TypeOK == state \in {"absent","proposed","chosen","skipped","dropped"} /\ last \in {"none","offer","watcher","choose","skip","drop"} /\ wasDropped \in BOOLEAN

\* words: Neither discovery nor a watcher can choose a project or resurrect a dropped one in one step.
NoSilentEnrollment == (state = "chosen" => last = "choose") /\ (wasDropped => last \notin {"offer","watcher"})
====
