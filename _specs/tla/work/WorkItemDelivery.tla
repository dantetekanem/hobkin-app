---- MODULE WorkItemDelivery ----
\* models: packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/unmerged.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/adopt.mjs, packages/hobkin/src/cli/work/after-merge.mjs, packages/hobkin/src/cli/work/checkpoint.mjs, packages/hobkin/src/cli/work/closed-issues.mjs, packages/hobkin/src/cli/work/closing.mjs, packages/hobkin/src/cli/work/deploys.mjs, packages/hobkin/src/cli/work/goals.mjs, packages/hobkin/src/cli/work/issues.mjs, packages/hobkin/src/cli/work/launches.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/refresh.mjs, packages/hobkin/src/cli/work/review.mjs, packages/hobkin/src/cli/work/risk-check.mjs, packages/hobkin/src/cli/work/ship.mjs, packages/hobkin/src/cli/work/stacks.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs, shared/protocol/work.ts, host/src/work.ts
\* words: A newly filed code item can be worked, returned for another try, delivered as a branch or pull request, or explicitly closed.
EXTENDS Naturals, TLAPS
VARIABLES state, hasBranch, hasPr, landed, last, localOnly
\* words: These values form the complete modeled state.
vars == <<state, hasBranch, hasPr, landed, last, localOnly>>

\* words: Begin with a newly filed ordinary code item; legacy records and goals are separate.
Init == localOnly \in BOOLEAN /\ state="open" /\ hasBranch=FALSE /\ hasPr=FALSE /\ landed=FALSE /\ last="file"

\* words: The director records its branch and marks an open item as doing.
\* code: packages/hobkin/src/cli/work/director.mjs:901
Start == state="open" /\ state'="doing" /\ hasBranch'=TRUE /\ last'="start" /\ UNCHANGED <<localOnly,hasPr,landed>>

\* words: An interrupted or failed run can return to open without dropping its branch.
\* code: packages/hobkin/src/cli/work/director.mjs:1069
Interrupted == state="doing" /\ state'="open" /\ last'="retry" /\ UNCHANGED <<localOnly,hasBranch,hasPr,landed>>

\* words: A verified branch handoff records the branch and its reviewable output.
\* code: packages/hobkin/src/cli/work/adopt.mjs:70
Deliver == state \in {"doing","open"} /\ state'="branch" /\ hasBranch'=TRUE /\ last'="deliver" /\ UNCHANGED <<localOnly,hasPr,landed>>

\* words: A dependency branch or its repair stays local unless the user explicitly asks to publish.
\* code: packages/hobkin/src/cli/work/controls.mjs:785
Publish == state="branch" /\ state'="pr" /\ hasPr'=TRUE /\ UNCHANGED <<localOnly,hasBranch,landed>>
           /\ (last'="explicit" \/ (~localOnly /\ last'="automatic"))

\* words: A pull request closed without merge returns the change to the local branch.
\* code: packages/hobkin/src/cli/work/unmerged.mjs:670
ClosePr == state="pr" /\ state'="branch" /\ hasPr'=FALSE /\ last'="closePR" /\ UNCHANGED <<localOnly,hasBranch,landed>>

\* words: A successful local or remote merge marks this code change landed.
\* code: packages/hobkin/src/cli/work/controls.mjs:531
Merge == state \in {"branch","pr"} /\ state'="merged" /\ landed'=TRUE /\ last'="merge" /\ UNCHANGED <<localOnly,hasBranch,hasPr>>

\* words: The user's own done action can close work without asserting that it merged.
\* code: packages/hobkin/src/cli/work/controls.mjs:1266
Done == state \in {"open","doing","branch","pr"} /\ state'="done" /\ last'="done" /\ UNCHANGED <<localOnly,hasBranch,hasPr,landed>>

\* words: Declining an item marks it as not approved.
\* code: packages/hobkin/src/cli/work/controls.mjs:903
Decline == state \in {"open","doing","branch","pr"} /\ state'="declined" /\ last'="decline" /\ UNCHANGED <<localOnly,hasBranch,hasPr,landed>>

\* words: Explicitly dropping the item removes it from the ordinary queue.
\* code: packages/hobkin/src/cli/work/controls.mjs:1258
Drop == state \in {"open","doing","branch","pr"} /\ state'="dropped" /\ last'="drop" /\ UNCHANGED <<localOnly,hasBranch,hasPr,landed>>

\* words: Consider one normal code-item episode up to handoff, landing or closure.
Next == Start \/ Interrupted \/ Deliver \/ Publish \/ ClosePr \/ Merge \/ Done \/ Decline \/ Drop
Spec == Init /\ [][Next]_vars

\* words: Every item status in this episode has a declared representation.
TypeOK == localOnly \in BOOLEAN /\ state \in {"open","doing","branch","pr","merged","done","declined","dropped"} /\ hasBranch \in BOOLEAN /\ hasPr \in BOOLEAN /\ landed \in BOOLEAN /\ last \in {"file","start","retry","deliver","explicit","automatic","closePR","merge","done","decline","drop"}

\* words: A pull request has a branch and a link, and only a merge has a landed receipt.
DoNotConfuseDoneWithLanded == (state="pr" => (hasPr /\ hasBranch)) /\ (landed <=> state="merged")

\* words: Unfinished work in this episode has a next move.
Terminal == (~ENABLED Next) => state \in {"merged","done","declined","dropped"}

\* words: No automatic publication can be the last action for a local-only item.
LocalByDefault == localOnly => last # "automatic"
Inv == TypeOK /\ DoNotConfuseDoneWithLanded /\ LocalByDefault /\ (state = "branch" => hasBranch)
LEMMA Base == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, DoNotConfuseDoneWithLanded, LocalByDefault

LEMMA Step == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Start \/ Interrupted \/ Deliver
  BY <1>1, SMT DEF Start, Interrupted, Deliver, Inv, TypeOK, DoNotConfuseDoneWithLanded, LocalByDefault
<1>2. CASE Publish \/ ClosePr \/ Merge
  BY <1>2, SMT DEF Publish, ClosePr, Merge, Inv, TypeOK, DoNotConfuseDoneWithLanded, LocalByDefault
<1>3. CASE Done \/ Decline \/ Drop
  BY <1>3, SMT DEF Done, Decline, Drop, Inv, TypeOK, DoNotConfuseDoneWithLanded, LocalByDefault
<1>4. CASE UNCHANGED vars
  BY <1>4 DEF vars, Inv, TypeOK, DoNotConfuseDoneWithLanded, LocalByDefault
<1>5. QED BY <1>1, <1>2, <1>3, <1>4 DEF Next

THEOREM Safety == Spec => []Inv
  BY Base, Step, PTL DEF Spec
====
