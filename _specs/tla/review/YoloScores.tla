---- MODULE YoloScores ----
\* models: packages/hobkin/src/cli/work/classified.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs
\* words: YOLO pass gating requires all five numeric score floors and an unblocked proof/risk decision without unwaived missing proof.
EXTENDS Integers, TLAPS
VARIABLES scores, missing, proof, risk, exceptionActive
\* words: Complete modeled YOLO review gate state.
vars == <<scores, missing, proof, risk, exceptionActive>>

\* words: Each default floor has a score just below it and one at it.
Bounded == [coverage: {4, 5}, proof: {4, 5}, safety: {7, 8}, visibility: {6, 7}, rollback: {6, 7}]
\* words: Proof verdict carried by the review decision.
ProofStates == {"demonstrated", "missing", "contradicted"}
\* words: Risk verdict carried by the review decision.
RiskStates == {"safe", "risky"}

\* words: Every field stays within its finite domain.
TypeOK == /\ scores \in Bounded
          /\ missing \in BOOLEAN
          /\ proof \in ProofStates
          /\ risk \in RiskStates
          /\ exceptionActive \in BOOLEAN

\* words: Initially all scores meet their default floors, proof is demonstrated, risk is safe, and no proof is missing or waived.
Init == /\ scores = [coverage |-> 5, proof |-> 5, safety |-> 8, visibility |-> 7, rollback |-> 7]
        /\ missing = FALSE
        /\ proof = "demonstrated"
        /\ risk = "safe"
        /\ exceptionActive = FALSE

\* code: packages/hobkin/src/cli/work/classified.mjs:164
\* words: A review supplies bounded scores, whether proof is missing, and the proof and risk decision with no waiver yet.
Review == /\ scores' \in Bounded
          /\ missing' \in BOOLEAN
          /\ proof' \in ProofStates
          /\ risk' \in RiskStates
          /\ exceptionActive' = FALSE

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:121
\* words: An unexpired matching exception becomes active for the current review decision.
GrantException == /\ ~exceptionActive
                  /\ exceptionActive' = TRUE
                  /\ UNCHANGED <<scores, missing, proof, risk>>

\* words: The review may be replaced or granted an active exception.
Next == Review \/ GrantException

\* words: Allow any sequence of reviews, exception grants, and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: No default score floor is broken.
FloorsOK == /\ scores.coverage >= 5 /\ scores.proof >= 5
            /\ scores.safety >= 8 /\ scores.visibility >= 7 /\ scores.rollback >= 7

\* words: A missing-proof note remains blocking unless the decision is missing-proof and waived by an active exception.
UnwaivedMissing == missing /\ ~(proof = "missing" /\ exceptionActive)

\* words: Passing requires all five floors, no unwaived missing proof, and either safe demonstrated proof or an active exception.
Pass == /\ FloorsOK
        /\ ~UnwaivedMissing
        /\ ((proof = "demonstrated" /\ risk = "safe") \/ exceptionActive)

\* words: A vector with a broken safety, rollback or visibility floor cannot pass.
Safe == Pass => /\ scores.safety >= 8 /\ scores.visibility >= 7 /\ scores.rollback >= 7

\* words: All five floors are necessary, including coverage and proof.
AllFloors == Pass => /\ scores.coverage >= 5 /\ scores.proof >= 5

\* words: High numeric scores cannot discharge unwaived missing proof, contradicted proof, or a risky decision.
ProofDecision == Pass => /\ ~UnwaivedMissing
                         /\ (~exceptionActive => (proof = "demonstrated" /\ risk = "safe" /\ ~missing))

\* words: Full inductive invariant combining types and all three gating safety properties.
Inv == TypeOK /\ Safe /\ AllFloors /\ ProofDecision

LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, Safe, AllFloors, ProofDecision, Pass, FloorsOK, UnwaivedMissing, Bounded, ProofStates, RiskStates

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Review
  BY <1>1 DEF Inv, TypeOK, Safe, AllFloors, ProofDecision, Pass, FloorsOK, UnwaivedMissing, Review, Bounded, ProofStates, RiskStates
<1>2. CASE GrantException
  BY <1>2 DEF Inv, TypeOK, Safe, AllFloors, ProofDecision, Pass, FloorsOK, UnwaivedMissing, GrantException
<1>3. CASE UNCHANGED vars
  BY <1>3 DEF Inv, TypeOK, Safe, AllFloors, ProofDecision, Pass, FloorsOK, UnwaivedMissing, vars
<1>4. QED
  BY <1>1, <1>2, <1>3 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

THEOREM FloorSafety == Spec => []Safe
<1>1. Inv => Safe
  BY DEF Inv
<1>2. QED
  BY AlwaysInv, <1>1, PTL

THEOREM EvidenceSafety == Spec => []AllFloors
<1>1. Inv => AllFloors
  BY DEF Inv
<1>2. QED
  BY AlwaysInv, <1>1, PTL

THEOREM ProofDecisionSafety == Spec => []ProofDecision
<1>1. Inv => ProofDecision
  BY DEF Inv
<1>2. QED
  BY AlwaysInv, <1>1, PTL
====
