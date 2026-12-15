---- MODULE WorkQueueTurns ----
\* models: packages/hobkin/src/cli/work/turns.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/director.mjs
\* words: Two projects compete for ordinary starts. A preview is not a charge. A fourth contested start goes to modelling.
EXTENDS Integers, TLAPS

\* Projection of the product ledger; modelling uses the same rotate function on a separate ledger.
\* A and B have fixed project priorities for this comparison. Ties may go either way.
\* Eligibility (including the weekly P3 cap) is observed afresh. The bound is in
\* contested starts, not elapsed time. No fairness is assumed for the environment.
Strides == {3, 4, 6, 12}
Offers == {"both", "onlyA", "onlyB", "onlyModel"}
Results == {"idle", "notCharged", "chargedA", "chargedB", "chargedModel"}
VARIABLES sa, sb, a, b, phase, pc, models, difference, skippedB
vars == <<sa, sb, a, b, phase, pc, models, difference, skippedB>>

\* a,b are normalized saved service. difference is independent history: A's weighted
\* service less B's since a solo start or initialization. skippedB counts consecutive
\* A wins while both projects have a row. Neither history variable guides selection.
Init == /\ sa \in Strides /\ sb \in Strides
        /\ a = 0 /\ b = 0 /\ phase = 0 /\ pc = "idle" /\ models = FALSE
        /\ difference = 0 /\ skippedB = 0

\* code: packages/hobkin/src/cli/work/plan.mjs:682
\* words: The director observes eligible work, including whether there are models to run.
Plan == /\ pc \in Results /\ pc' \in Offers /\ models' \in BOOLEAN
        /\ (pc' = "onlyModel" => models')
        /\ UNCHANGED <<sa, sb, a, b, phase, difference, skippedB>>

\* code: packages/hobkin/src/cli/work/director.mjs:244
\* words: A read, restart before admission, refused run or priority override saves no ordinary turn.
NoCharge == /\ pc \in Offers /\ pc' = "notCharged"
            /\ UNCHANGED <<sa, sb, a, b, phase, models, difference, skippedB>>

\* code: packages/hobkin/src/cli/work/turns.mjs:49
ModelDue == models /\ (pc = "onlyModel" \/ phase = 3)
Product == /\ ~ModelDue /\ phase' = IF models THEN phase + 1 ELSE phase
           /\ UNCHANGED <<sa, sb, models>>

\* code: packages/hobkin/src/cli/work/turns.mjs:28
\* words: Charge A once, subtract its old score from B, and drop B's score if B is not competing.
StartA == /\ (pc = "onlyA" \/ (pc = "both" /\ a <= b)) /\ Product
          /\ a' = sa /\ b' = IF pc = "both" THEN b - a ELSE 0
          /\ difference' = IF pc = "both" THEN difference + sa ELSE sa
          /\ skippedB' = IF pc = "both" THEN skippedB + 1 ELSE 0
          /\ pc' = "chargedA"

\* code: packages/hobkin/src/cli/work/turns.mjs:29
\* words: The same rule for B. A cannot bank time while absent.
StartB == /\ (pc = "onlyB" \/ (pc = "both" /\ b <= a)) /\ Product
          /\ b' = sb /\ a' = IF pc = "both" THEN a - b ELSE 0
          /\ difference' = IF pc = "both" THEN difference - sb ELSE 0 - sb
          /\ skippedB' = 0 /\ pc' = "chargedB"

\* code: packages/hobkin/src/cli/work/turns.mjs:51
\* words: Model-only work borrows idle capacity. Only contested turns move the shared phase.
StartModel == /\ pc \in Offers /\ ModelDue /\ pc' = "chargedModel"
              /\ phase' = IF pc = "onlyModel" THEN phase ELSE 0
              /\ UNCHANGED <<sa, sb, a, b, models, difference, skippedB>>

Next == Plan \/ NoCharge \/ StartA \/ StartB \/ StartModel
Spec == Init /\ [][Next]_vars

\* words: Counters stay bounded across arbitrarily many changes of eligibility.
TypeOK == /\ sa \in Strides /\ sb \in Strides /\ models \in BOOLEAN
          /\ pc \in (Offers \cup Results) /\ phase \in 0..3
          /\ a \in 0..sa /\ b \in 0..sb /\ difference \in Int /\ skippedB \in Nat
\* words: While both stay eligible the service gap is bounded by one stride. Thus charging 3,4,6,12 gives shares 4:3:2:1.
Weighted == /\ difference = a - b /\ 0 - sb <= difference /\ difference <= sa
\* words: Even a project costing twelve units cannot lose six consecutive head-to-head turns to a project costing three.
NoStarvation == /\ skippedB <= 5 /\ 3 * skippedB <= difference + sb
Inv == TypeOK /\ Weighted /\ NoStarvation

\* words: Reads and priority overrides do not change the ledger. The fourth contested turn cannot be spent on product work.
Discipline ==
  /\ ((Plan \/ NoCharge) => UNCHANGED <<a, b, phase>>)
  /\ (StartModel => UNCHANGED <<a, b>>)
  /\ ((StartModel /\ pc # "onlyModel") => (phase = 3 /\ phase' = 0))
  /\ (((StartA \/ StartB) /\ models) => (phase < 3 /\ phase' = phase + 1))
  /\ ((~models \/ pc = "onlyModel") => phase' = phase)
FairTurns == [][Discipline]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Weighted, NoStarvation, Strides, Offers, Results

LEMMA Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Plan
  BY <1>1, SMT DEF Plan, Inv, TypeOK, Weighted, NoStarvation
<1>2. CASE NoCharge
  BY <1>2, SMT DEF NoCharge, Inv, TypeOK, Weighted, NoStarvation, Results
<1>3. CASE StartA
  BY <1>3, SMT DEF StartA, Product, ModelDue, Inv, TypeOK, Weighted, NoStarvation, Strides, Results
<1>4. CASE StartB
  BY <1>4, SMT DEF StartB, Product, ModelDue, Inv, TypeOK, Weighted, NoStarvation, Strides, Results
<1>5. CASE StartModel
  BY <1>5, SMT DEF StartModel, Inv, TypeOK, Weighted, NoStarvation, Results
<1>6. CASE UNCHANGED vars
  BY <1>6 DEF vars, Inv, TypeOK, Weighted, NoStarvation
<1>7. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

THEOREM Safe == Spec => []Inv
  BY Initial, Preserve, PTL DEF Spec

THEOREM Turns == Spec => FairTurns
<1>1. Inv /\ Next => Discipline
  BY SMT DEF Next, Discipline, Inv, TypeOK, Plan, NoCharge, StartA, StartB, StartModel, ModelDue, Product, Offers, Results
<1>2. Inv /\ [Next]_vars => [Discipline]_vars
  BY <1>1
<1>3. QED
  BY <1>2, Safe, PTL DEF Spec, FairTurns
====
