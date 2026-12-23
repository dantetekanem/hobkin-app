---- MODULE DecisionEvidenceReview ----
\* models: packages/hobkin/src/cli/decisions.mjs, packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/action-dismissal.mjs
\* words: One evidence review for a handed-off action. The review has its own receipt and never answers the original action.
EXTENDS TLAPS

VARIABLES status, annotated, retained, hidden, receipt, everRestored
vars == <<status, annotated, retained, hidden, receipt, everRestored>>
Statuses == {"open", "retired", "closed-elsewhere"}
Receipts == {"none", "retire", "retain"}
Visible == status = "open" /\ annotated /\ ~retained /\ ~hidden /\ receipt = "none"

Init == /\ status = "open" /\ annotated = FALSE /\ retained = FALSE /\ hidden = FALSE
        /\ receipt = "none" /\ everRestored = FALSE

\* code: packages/hobkin/src/cli/decisions.mjs:261
Annotate == /\ status = "open" /\ ~annotated /\ annotated' = TRUE
            /\ UNCHANGED <<status, retained, hidden, receipt, everRestored>>

\* code: packages/hobkin/src/cli/pending-read.mjs:258
Dismiss == /\ Visible /\ hidden' = TRUE
           /\ UNCHANGED <<status, annotated, retained, receipt, everRestored>>

\* code: packages/hobkin/src/cli/pending-read.mjs:270
Restore == /\ status = "open" /\ annotated /\ hidden /\ receipt = "none"
           /\ hidden' = FALSE /\ everRestored' = TRUE
           /\ UNCHANGED <<status, annotated, retained, receipt>>

\* code: packages/hobkin/src/cli/application.mjs:2632
Select == /\ Visible /\ receipt' \in {"retire", "retain"}
          /\ UNCHANGED <<status, annotated, retained, hidden, everRestored>>

\* code: packages/hobkin/src/cli/decisions.mjs:272
Retire == /\ status = "open" /\ annotated /\ ~retained /\ receipt = "retire"
          /\ status' = "retired" /\ UNCHANGED <<annotated, retained, hidden, receipt, everRestored>>

\* code: packages/hobkin/src/cli/decisions.mjs:275
Retain == /\ status = "open" /\ annotated /\ ~retained /\ receipt = "retain"
          /\ retained' = TRUE /\ UNCHANGED <<status, annotated, hidden, receipt, everRestored>>

\* code: packages/hobkin/src/cli/decisions.mjs:683
CloseElsewhere == /\ status = "open" /\ status' = "closed-elsewhere"
                  /\ UNCHANGED <<annotated, retained, hidden, receipt, everRestored>>

Next == Annotate \/ Dismiss \/ Restore \/ Select \/ Retire \/ Retain \/ CloseElsewhere
Spec == Init /\ [][Next]_vars

TypeOK == /\ status \in Statuses /\ receipt \in Receipts
          /\ annotated \in BOOLEAN /\ retained \in BOOLEAN /\ hidden \in BOOLEAN /\ everRestored \in BOOLEAN
ReviewIsolation ==
  /\ (hidden => annotated /\ receipt = "none")
  /\ (receipt # "none" => annotated)
  /\ (retained => annotated /\ receipt = "retain")
  /\ (status = "retired" => annotated /\ receipt = "retire" /\ ~retained)
  /\ (status # "open" \/ retained \/ receipt # "none" => ~Visible)
Inv == TypeOK /\ ReviewIsolation

\* A review selection may be interrupted after its receipt, or simply never made. Stopping is allowed.
RetainKeepsOpen == [][Retain => status' = "open"]_vars
TerminalSticks == [][status # "open" => status' = status]_vars

LEMMA Base == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible

LEMMA Step == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Annotate
  BY <1>1, SMT DEF Annotate, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>2. CASE Dismiss
  BY <1>2, SMT DEF Dismiss, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>3. CASE Restore
  BY <1>3, SMT DEF Restore, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>4. CASE Select
  BY <1>4, SMT DEF Select, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>5. CASE Retire
  BY <1>5, SMT DEF Retire, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>6. CASE Retain
  BY <1>6, SMT DEF Retain, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>7. CASE CloseElsewhere
  BY <1>7, SMT DEF CloseElsewhere, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>8. CASE UNCHANGED vars
  BY <1>8, SMT DEF vars, Inv, TypeOK, ReviewIsolation, Statuses, Receipts, Visible
<1>9. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM Safety == Spec => []Inv
  BY Base, Step, PTL DEF Spec
====
