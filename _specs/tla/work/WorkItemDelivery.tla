---- MODULE WorkItemDelivery ----
\* models: packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/unmerged.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/adopt.mjs, packages/hobkin/src/cli/work/after-merge.mjs, packages/hobkin/src/cli/work/checkpoint.mjs, packages/hobkin/src/cli/work/closed-issues.mjs, packages/hobkin/src/cli/work/closing.mjs, packages/hobkin/src/cli/work/deploys.mjs, packages/hobkin/src/cli/work/goals.mjs, packages/hobkin/src/cli/work/issues.mjs, packages/hobkin/src/cli/work/launches.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/refresh.mjs, packages/hobkin/src/cli/work/review.mjs, packages/hobkin/src/cli/work/risk-check.mjs, packages/hobkin/src/cli/work/ship.mjs, packages/hobkin/src/cli/work/stacks.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs, shared/protocol/work.ts, host/src/work.ts
\* words: A newly filed code item can be worked, returned for another try, delivered as a branch or pull request, or explicitly closed.
EXTENDS Naturals
VARIABLES state, hasBranch, hasPr, landed, last
\* words: These values form the complete modeled state.
vars == <<state, hasBranch, hasPr, landed, last>>

\* words: Begin with a newly filed ordinary code item; legacy records and goals are separate.
Init == state="open" /\ hasBranch=FALSE /\ hasPr=FALSE /\ landed=FALSE /\ last="file"

\* words: The director records its branch and marks an open item as doing.
\* code: packages/hobkin/src/cli/work/director.mjs:901
Start == state="open" /\ state'="doing" /\ hasBranch'=TRUE /\ last'="start" /\ UNCHANGED <<hasPr,landed>>

\* words: An interrupted or failed run can return to open without dropping its branch.
\* code: packages/hobkin/src/cli/work/director.mjs:1069
Interrupted == state="doing" /\ state'="open" /\ last'="retry" /\ UNCHANGED <<hasBranch,hasPr,landed>>

\* words: A verified branch handoff records the branch and its reviewable output.
\* code: packages/hobkin/src/cli/work/adopt.mjs:70
Deliver == state \in {"doing","open"} /\ state'="branch" /\ hasBranch'=TRUE /\ last'="deliver" /\ UNCHANGED <<hasPr,landed>>

\* words: Publishing a branch records the pull request link.
\* code: packages/hobkin/src/cli/work/controls.mjs:760
Publish == state="branch" /\ state'="pr" /\ hasPr'=TRUE /\ last'="publish" /\ UNCHANGED <<hasBranch,landed>>

\* words: A pull request closed without merge returns the change to the local branch.
\* code: packages/hobkin/src/cli/work/unmerged.mjs:670
ClosePr == state="pr" /\ state'="branch" /\ hasPr'=FALSE /\ last'="closePR" /\ UNCHANGED <<hasBranch,landed>>

\* words: A successful local or remote merge marks this code change landed.
\* code: packages/hobkin/src/cli/work/controls.mjs:531
Merge == state \in {"branch","pr"} /\ state'="merged" /\ landed'=TRUE /\ last'="merge" /\ UNCHANGED <<hasBranch,hasPr>>

\* words: The user's own done action can close work without asserting that it merged.
\* code: packages/hobkin/src/cli/work/controls.mjs:1266
Done == state \in {"open","doing","branch","pr"} /\ state'="done" /\ last'="done" /\ UNCHANGED <<hasBranch,hasPr,landed>>

\* words: Declining an item marks it as not approved.
\* code: packages/hobkin/src/cli/work/controls.mjs:903
Decline == state \in {"open","doing","branch","pr"} /\ state'="declined" /\ last'="decline" /\ UNCHANGED <<hasBranch,hasPr,landed>>

\* words: Explicitly dropping the item removes it from the ordinary queue.
\* code: packages/hobkin/src/cli/work/controls.mjs:1258
Drop == state \in {"open","doing","branch","pr"} /\ state'="dropped" /\ last'="drop" /\ UNCHANGED <<hasBranch,hasPr,landed>>

\* words: Consider one normal code-item episode up to handoff, landing or closure.
Next == Start \/ Interrupted \/ Deliver \/ Publish \/ ClosePr \/ Merge \/ Done \/ Decline \/ Drop

\* words: Every item status in this episode has a declared representation.
TypeOK == state \in {"open","doing","branch","pr","merged","done","declined","dropped"} /\ hasBranch \in BOOLEAN /\ hasPr \in BOOLEAN /\ landed \in BOOLEAN /\ last \in {"file","start","retry","deliver","publish","closePR","merge","done","decline","drop"}

\* words: A pull request has a branch and a link, and only a merge has a landed receipt.
DoNotConfuseDoneWithLanded == (state="pr" => (hasPr /\ hasBranch)) /\ (landed <=> state="merged")

\* words: Unfinished work in this episode has a next move.
Terminal == (~ENABLED Next) => state \in {"merged","done","declined","dropped"}
====
