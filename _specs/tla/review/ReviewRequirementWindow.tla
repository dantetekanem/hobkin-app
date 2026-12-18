---- MODULE ReviewRequirementWindow ----
\* models: packages/change-review/src/decision.ts, shared/review/needs.ts
\* words: Limiting the displayed reasons must preserve the strongest kind of evidence in the full list.
EXTENDS Naturals, TLAPS
CONSTANT Limit
ASSUME Positive == Limit \in Nat /\ Limit > 0
\* Prefix counts are history variables. The other three count the actual capped buckets.
VARIABLES bad, missing, other, conflicts, gaps, rest
vars == <<bad, missing, other, conflicts, gaps, rest>>
MinOf(a,b) == IF a < b THEN a ELSE b
Admit(n) == IF n < Limit THEN n + 1 ELSE n
Init == /\ bad = 0 /\ missing = 0 /\ other = 0
        /\ conflicts = 0 /\ gaps = 0 /\ rest = 0

\* code: packages/change-review/src/decision.ts:76
Conflict == /\ bad' = bad + 1 /\ conflicts' = Admit(conflicts)
            /\ UNCHANGED <<missing, other, gaps, rest>>
\* code: packages/change-review/src/decision.ts:76
Gap == /\ missing' = missing + 1 /\ gaps' = Admit(gaps)
       /\ UNCHANGED <<bad, other, conflicts, rest>>
\* code: packages/change-review/src/decision.ts:76
Ordinary == /\ other' = other + 1 /\ rest' = Admit(rest)
            /\ UNCHANGED <<bad, missing, conflicts, gaps>>
Next == Conflict \/ Gap \/ Ordinary
Spec == Init /\ [][Next]_vars

\* The order inside a bucket is not modeled. Below the cap every item is kept.
\* code: packages/change-review/src/decision.ts:79
VisibleGaps == MinOf(gaps, Limit - conflicts)
Shown == conflicts + VisibleGaps + MinOf(rest, Limit - conflicts - VisibleGaps)
TypeOK == /\ bad \in Nat /\ missing \in Nat /\ other \in Nat
          /\ conflicts \in 0..Limit /\ gaps \in 0..Limit /\ rest \in 0..Limit
Accounting == /\ conflicts = MinOf(bad, Limit) /\ gaps = MinOf(missing, Limit)
              /\ rest = MinOf(other, Limit)
FullWindow == Shown = MinOf(bad + missing + other, Limit)
Strongest == /\ (bad > 0 <=> conflicts > 0)
             /\ (bad = 0 => (missing > 0 <=> VisibleGaps > 0))
Inv == TypeOK /\ Accounting
\* Only TLC bounds the stream; the induction does not assume this constraint.
Small == bad + missing + other <= 8

LEMMA Start == Init => Inv
  BY Positive, SMT DEF Init, Inv, TypeOK, Accounting, MinOf
LEMMA Preserve == Inv /\ [Next]_vars => Inv'
  BY Positive, SMT DEF Inv, TypeOK, Accounting, Next, Conflict, Gap, Ordinary, vars, Admit, MinOf
LEMMA Projection == Inv => Strongest /\ FullWindow
  BY Positive, SMT DEF Inv, TypeOK, Accounting, Strongest, FullWindow, VisibleGaps, Shown, MinOf
THEOREM WindowSafety == Spec => [](Strongest /\ FullWindow)
  BY Start, Preserve, Projection, PTL DEF Spec
====
