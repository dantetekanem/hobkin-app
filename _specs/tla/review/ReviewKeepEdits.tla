---- MODULE ReviewKeepEdits ----
\* models: packages/hobkin/src/cli/work/tree.mjs, host/src/review/reviews.ts, ui/src/features/review/verdict.ts
\* words: An overlap needs its own confirmed branch. A failed or successful ref update leaves the index and working files on the original commit.
EXTENDS Naturals, TLAPS
VARIABLES phase, live, shown, agreed, checkout, files, index, landed
vars == <<phase, live, shown, agreed, checkout, files, index, landed>>
\* One generation identifies the observed base, head, holder, affected paths and fresh branch name.
Ids == {1, 2}
Init == /\ phase = "idle" /\ live = 1 /\ shown = 0 /\ agreed = 0
        /\ checkout = "base" /\ files = "dirty" /\ index = "staged" /\ landed = 0
\* code: packages/hobkin/src/cli/work/tree.mjs:481
Preview == /\ phase = "idle" /\ shown' = live /\ phase' = "shown"
           /\ UNCHANGED <<live, agreed, checkout, files, index, landed>>
\* code: ui/src/features/review/verdict.ts:96
Cancel == /\ phase = "shown" /\ phase' = "idle" /\ shown' = 0
          /\ UNCHANGED <<live, agreed, checkout, files, index, landed>>
\* code: host/src/review/reviews.ts:2791
Confirm == /\ phase = "shown" /\ agreed' = shown /\ phase' = "confirmed"
           /\ UNCHANGED <<shown, live, checkout, files, index, landed>>
\* External invalidation before switching or a CAS failure afterwards.
\* code: packages/hobkin/src/cli/work/tree.mjs:512
Move == /\ live = 1 /\ live' = 2 /\ phase # "merged"
        /\ UNCHANGED <<phase, shown, agreed, checkout, files, index, landed>>
\* code: packages/hobkin/src/cli/work/tree.mjs:517
Keep == /\ phase = "confirmed" /\ live = agreed /\ checkout = "base"
        /\ checkout' = "kept" /\ phase' = "switch"
        /\ UNCHANGED <<shown, agreed, live, files, index, landed>>
\* code: packages/hobkin/src/cli/work/tree.mjs:546
Advance == /\ phase = "switch" /\ live = agreed /\ phase' = "merged" /\ landed' = live
           /\ UNCHANGED <<live, shown, agreed, checkout, files, index>>
\* code: packages/hobkin/src/cli/work/tree.mjs:548
Refuse == /\ phase \in {"confirmed", "switch"} /\ live # agreed /\ phase' = "refused"
          /\ UNCHANGED <<live, shown, agreed, checkout, files, index, landed>>
Next == Preview \/ Cancel \/ Confirm \/ Move \/ Keep \/ Advance \/ Refuse
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"idle", "shown", "confirmed", "switch", "merged", "refused"}
          /\ live \in Ids /\ shown \in Ids \cup {0} /\ agreed \in Ids \cup {0}
          /\ checkout \in {"base", "kept"} /\ landed \in Ids \cup {0}
Preserved == files = "dirty" /\ index = "staged"
Consent == /\ (phase # "idle" => shown \in Ids)
           /\ (phase \in {"confirmed", "switch", "merged", "refused"} => agreed = shown)
           /\ (checkout = "kept" => phase \in {"switch", "merged", "refused"})
           /\ (phase \in {"switch", "merged"} => checkout = "kept")
Pinned == IF phase = "merged" THEN landed = agreed /\ landed = live ELSE landed = 0
Inv == TypeOK /\ Preserved /\ Consent /\ Pinned
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Preserved, Consent, Pinned, Ids
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Next, Preview, Cancel, Confirm, Move, Keep, Advance, Refuse, vars, Inv, TypeOK, Preserved, Consent, Pinned, Ids
THEOREM KeepSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
