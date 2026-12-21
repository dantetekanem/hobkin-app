---- MODULE ReviewHandoff ----
\* models: packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/tree.mjs
\* words: Work offers a pending commit only after rechecking its own checkout, never a dirty working copy.
EXTENDS Naturals, TLAPS
\* A comparison and a checkout read are separate observations. A different reader must
\* check the live ref again at approval; no Git lock spans the time a person spends reading.
VARIABLES live, clean, pending, compared, changed, stage, offered, evidence
vars == <<live, clean, pending, compared, changed, stage, offered, evidence>>
Heads == {1, 2}
Init == /\ live = 1 /\ clean = FALSE /\ pending = FALSE /\ stage = "working"
        /\ compared = 0 /\ changed = FALSE /\ offered = 0 /\ evidence = FALSE
\* code: packages/hobkin/src/cli/work/tree.mjs:319
Edit == /\ live' \in Heads /\ clean' \in BOOLEAN /\ pending' \in BOOLEAN
        /\ UNCHANGED <<compared, changed, stage, offered, evidence>>
\* code: packages/hobkin/src/cli/work/controls.mjs:993
Compare == /\ stage \in {"working", "retry"} /\ compared' = live /\ changed' = pending
           /\ stage' = "checking" /\ UNCHANGED <<live, clean, pending, offered, evidence>>
\* Missing ref, incomplete Git operation, mismatched acceptance or invalid PR can also refuse a handoff.
\* code: packages/hobkin/src/cli/work/controls.mjs:996
Retry == /\ stage = "checking" /\ stage' = "retry"
         /\ UNCHANGED <<live, clean, pending, compared, changed, offered, evidence>>
\* code: packages/hobkin/src/cli/work/controls.mjs:1004
Offer == /\ stage = "checking" /\ live = compared /\ changed /\ clean
         /\ stage' = "review" /\ offered' = live /\ evidence' = clean
         /\ UNCHANGED <<live, clean, pending, compared, changed>>
\* Only the verified tip, never a checkout or a moving branch name, is the push source.
\* code: packages/hobkin/src/cli/work/controls.mjs:818
Publish == /\ stage = "checking" /\ live = compared /\ changed /\ clean
           /\ stage' = "publish" /\ offered' = compared /\ evidence' = clean
           /\ UNCHANGED <<live, clean, pending, compared, changed>>
Next == Edit \/ Compare \/ Retry \/ Offer \/ Publish
Spec == Init /\ [][Next]_vars
TypeOK == /\ live \in Heads /\ compared \in Heads \cup {0} /\ offered \in Heads \cup {0}
          /\ clean \in BOOLEAN /\ pending \in BOOLEAN /\ changed \in BOOLEAN /\ evidence \in BOOLEAN
          /\ stage \in {"working", "retry", "checking", "review", "publish"}
Pinned == IF stage \in {"review", "publish"} THEN offered = compared /\ offered # 0 /\ evidence /\ changed
          ELSE offered = 0 /\ ~evidence
Inv == TypeOK /\ Pinned
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Pinned, Heads
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Next, Edit, Compare, Retry, Offer, Publish, vars, Inv, TypeOK, Pinned, Heads
THEOREM HandoffSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
