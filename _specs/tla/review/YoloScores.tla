---- MODULE YoloScores ----
EXTENDS Integers, TLAPS
\* models: packages/hobkin/src/cli/work/classified.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs
VARIABLE scores
\* words: Each default floor has a score just below it and one at it.
Bounded == [coverage: {4,5}, proof: {4,5}, safety: {7,8}, visibility: {6,7}, rollback: {6,7}]
\* words: All scores initially meet their default floors.
Init == scores = [coverage |-> 5, proof |-> 5, safety |-> 8, visibility |-> 7, rollback |-> 7]
\* code: packages/hobkin/src/cli/work/classified.mjs:53
\* words: A review supplies a bounded vector of scores.
Review == scores' \in Bounded
\* words: The next review may change any score.
Next == Review
\* words: No default floor is broken.
Pass == /\ scores.coverage >= 5 /\ scores.proof >= 5
        /\ scores.safety >= 8 /\ scores.visibility >= 7 /\ scores.rollback >= 7
\* words: A vector with a broken safety, rollback or visibility floor cannot pass.
Safe == Pass => /\ scores.safety >= 8 /\ scores.visibility >= 7 /\ scores.rollback >= 7
THEOREM FloorSafety == Safe
BY DEF Safe, Pass
\* words: All five floors are necessary, including coverage and proof.
AllFloors == Pass => /\ scores.coverage >= 5 /\ scores.proof >= 5
THEOREM EvidenceSafety == AllFloors
BY DEF AllFloors, Pass
====
