---- MODULE ReviewRatingCaps ----
\* models: packages/change-review/src/needs.ts
\* words: Measured caps hold high-risk safety to at most 5 and unproven or CI-only coverage and proof strictly below the default floor of 5.
EXTENDS Integers, TLAPS
VARIABLES rawSafety, rawCoverage, rawProof, high, proven, ciPassed, safety, coverage, proof
\* words: Raw scores, measured facts, and stored capped ratings.
vars == <<rawSafety, rawCoverage, rawProof, high, proven, ciPassed, safety, coverage, proof>>

\* words: A rating is a whole number from one to ten.
Scores == 1..10
\* words: The smaller of two integers.
Min(a, b) == IF a < b THEN a ELSE b
\* words: A high-risk part limits the safety rating to five.
SafetyCap(n, h) == IF h THEN Min(n, 5) ELSE n
\* words: Unproven definitions cap coverage at 4 when CI passed and 3 when nothing ran.
CoverageCap(n, p, ci) == IF p THEN n ELSE IF ci THEN Min(n, 4) ELSE Min(n, 3)
\* words: Unproven definitions cap proof at 4 even when CI passed.
ProofCap(n, p) == IF p THEN n ELSE Min(n, 4)

\* words: Every score lies in 1..10 and every measured fact is a boolean.
TypeOK == /\ rawSafety \in Scores /\ rawCoverage \in Scores /\ rawProof \in Scores
          /\ safety \in Scores /\ coverage \in Scores /\ proof \in Scores
          /\ high \in BOOLEAN /\ proven \in BOOLEAN /\ ciPassed \in BOOLEAN

\* words: Initially all raw and stored ratings start at one with no measured high risk, local proof, or CI pass.
Init == /\ rawSafety = 1 /\ rawCoverage = 1 /\ rawProof = 1
        /\ high = FALSE /\ proven = FALSE /\ ciPassed = FALSE
        /\ safety = 1 /\ coverage = 1 /\ proof = 1

\* code: packages/change-review/src/needs.ts:243
\* words: A safety rating is retained only up to the measured high-risk cap.
RateSafety == \E n \in Scores :
    /\ n # rawSafety
    /\ rawSafety' = n
    /\ safety' = SafetyCap(n, high)
    /\ UNCHANGED <<rawCoverage, rawProof, high, proven, ciPassed, coverage, proof>>

\* code: packages/change-review/src/needs.ts:231
\* words: A coverage rating is retained only up to the measured unproven or CI-only cap.
RateCoverage == \E n \in Scores :
    /\ n # rawCoverage
    /\ rawCoverage' = n
    /\ coverage' = CoverageCap(n, proven, ciPassed)
    /\ UNCHANGED <<rawSafety, rawProof, high, proven, ciPassed, safety, proof>>

\* code: packages/change-review/src/needs.ts:238
\* words: A proof rating is retained only up to the measured unproven cap.
RateProof == \E n \in Scores :
    /\ n # rawProof
    /\ rawProof' = n
    /\ proof' = ProofCap(n, proven)
    /\ UNCHANGED <<rawSafety, rawCoverage, high, proven, ciPassed, safety, coverage>>

\* code: packages/change-review/src/needs.ts:431
\* words: Updating measured facts unwraps raw scores and reapplies every cap cleanly.
ReapplyCaps == \E h \in BOOLEAN, p \in BOOLEAN, ci \in BOOLEAN :
    /\ <<h, p, ci>> # <<high, proven, ciPassed>>
    /\ high' = h /\ proven' = p /\ ciPassed' = ci
    /\ safety' = SafetyCap(rawSafety, h)
    /\ coverage' = CoverageCap(rawCoverage, p, ci)
    /\ proof' = ProofCap(rawProof, p)
    /\ UNCHANGED <<rawSafety, rawCoverage, rawProof>>

\* words: Either a criterion is rated or measured facts change and caps are reapplied.
Next == RateSafety \/ RateCoverage \/ RateProof \/ ReapplyCaps

\* words: Allow any sequence of ratings, cap reapplications, and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: Stored ratings match the exact measured cap functions on the raw scores.
ExactCaps == /\ safety = SafetyCap(rawSafety, high)
             /\ coverage = CoverageCap(rawCoverage, proven, ciPassed)
             /\ proof = ProofCap(rawProof, proven)

\* words: Stored ratings never exceed raw inputs and high risk caps safety at 5.
Safe == /\ safety <= rawSafety
        /\ coverage <= rawCoverage
        /\ proof <= rawProof
        /\ (high => safety <= 5)

\* words: Unproven definitions hold coverage at 4 with CI pass or 3 without, and proof at 4.
UnprovenCaps == /\ (~proven => coverage <= IF ciPassed THEN 4 ELSE 3)
                /\ (~proven => proof <= 4)

\* words: Neither unproven nor CI-only definitions ever reach the default floor of 5.
BelowDefaultFloor == ~proven => (coverage < 5 /\ proof < 5)

\* words: Full inductive invariant combining types and exact cap projection.
Inv == TypeOK /\ ExactCaps

LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, ExactCaps, SafetyCap, CoverageCap, ProofCap, Min, Scores

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE RateSafety
  BY <1>1 DEF Inv, TypeOK, ExactCaps, RateSafety, SafetyCap, Min, Scores
<1>2. CASE RateCoverage
  BY <1>2 DEF Inv, TypeOK, ExactCaps, RateCoverage, CoverageCap, Min, Scores
<1>3. CASE RateProof
  BY <1>3 DEF Inv, TypeOK, ExactCaps, RateProof, ProofCap, Min, Scores
<1>4. CASE ReapplyCaps
  BY <1>4 DEF Inv, TypeOK, ExactCaps, ReapplyCaps, SafetyCap, CoverageCap, ProofCap, Min, Scores
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF Inv, TypeOK, ExactCaps, vars
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

THEOREM AlwaysCapsSafe == Spec => [](Safe /\ UnprovenCaps /\ BelowDefaultFloor)
<1>1. Inv => (Safe /\ UnprovenCaps /\ BelowDefaultFloor)
  BY DEF Inv, TypeOK, ExactCaps, Safe, UnprovenCaps, BelowDefaultFloor, SafetyCap, CoverageCap, ProofCap, Min, Scores
<1>2. QED
  BY AlwaysInv, <1>1, PTL
====
