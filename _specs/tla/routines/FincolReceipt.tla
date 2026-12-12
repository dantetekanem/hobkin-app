---- MODULE FincolReceipt ----
\* models: packages/hobkin/src/cli/confirm-routine.mjs, packages/hobkin/src/cli/fincol-receipt.mjs
\* words: A confirmed invocation folds two provider streams into one sanitized check note and verifier input.
EXTENDS TLAPS

\* Provider reduction abstracts upload arrays: reported requires every expected,
\* distinct correlation (or an explicitly empty period). Missing and partial are
\* possible even at exit zero. An invalid frame anywhere poisons the batch.
VARIABLES phase, scotia, wealth, invalid, noise, processOK, note, input
vars == <<phase, scotia, wealth, invalid, noise, processOK, note, input>>
Outcomes == {"missing", "reported", "skipped", "incomplete", "failed", "partial_failure"}
Summaries == {"none", "reported", "needs_prior_proof", "unresolved"}
Init == /\ phase = "waiting" /\ scotia = "missing" /\ wealth = "missing"
        /\ invalid = FALSE /\ noise = FALSE /\ processOK = FALSE
        /\ note = "none" /\ input = "none"
\* code: packages/hobkin/src/cli/confirm-routine.mjs:251
Confirm == /\ phase = "waiting" /\ phase' = "reading"
           /\ UNCHANGED <<scotia, wealth, invalid, noise, processOK, note, input>>
\* code: packages/hobkin/src/cli/fincol-receipt.mjs:128
CaptureScotia == /\ phase = "reading" /\ scotia = "missing"
                 /\ scotia' \in Outcomes \ {"missing"}
                 /\ UNCHANGED <<phase, wealth, invalid, noise, processOK, note, input>>
\* code: packages/hobkin/src/cli/fincol-receipt.mjs:128
CaptureWealth == /\ phase = "reading" /\ wealth = "missing"
                 /\ wealth' \in Outcomes \ {"missing"}
                 /\ UNCHANGED <<phase, scotia, invalid, noise, processOK, note, input>>
\* code: packages/hobkin/src/cli/fincol-receipt.mjs:129
RejectFrame == /\ phase = "reading" /\ invalid' = TRUE
               /\ UNCHANGED <<phase, scotia, wealth, noise, processOK, note, input>>
\* The history bit records discarded chatter so TLC can distinguish this step.
\* code: packages/hobkin/src/cli/fincol-receipt.mjs:142
DropLog == /\ phase = "reading" /\ noise' = TRUE
           /\ UNCHANGED <<phase, scotia, wealth, invalid, processOK, note, input>>
\* code: packages/hobkin/src/cli/fincol-receipt.mjs:110
Reduce(ok) == IF invalid \/ ~ok \/ scotia \notin {"reported", "skipped"} \/ wealth \notin {"reported", "skipped"}
              THEN "unresolved"
              ELSE IF scotia = "skipped" \/ wealth = "skipped" THEN "needs_prior_proof" ELSE "reported"
\* code: packages/hobkin/src/cli/confirm-routine.mjs:291
Store == /\ phase = "reading" /\ phase' = "stored"
         /\ processOK' \in BOOLEAN /\ note' = Reduce(processOK')
         /\ UNCHANGED <<scotia, wealth, invalid, noise, input>>
\* code: packages/hobkin/src/cli/confirm-routine.mjs:295
Consume == /\ phase = "stored" /\ phase' = "delivered" /\ input' = note
           /\ UNCHANGED <<scotia, wealth, invalid, noise, processOK, note>>
Next == Confirm \/ CaptureScotia \/ CaptureWealth \/ RejectFrame \/ DropLog \/ Store \/ Consume
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"waiting", "reading", "stored", "delivered"}
          /\ scotia \in Outcomes /\ wealth \in Outcomes
          /\ invalid \in BOOLEAN /\ noise \in BOOLEAN /\ processOK \in BOOLEAN
          /\ note \in Summaries /\ input \in Summaries
\* words: Only the observation vocabulary crosses the storage boundary, never a log or a ledger verdict.
SameReceipt == /\ (phase \in {"waiting", "reading"} => note = "none")
               /\ (phase # "delivered" => input = "none")
               /\ (phase = "delivered" => input = note)
\* words: A skip never supplies current-run proof. A malformed or timed-out batch never reports full evidence.
AllReported == /\ (note = "reported" => ~invalid /\ processOK /\ scotia = "reported" /\ wealth = "reported")
               /\ (note = "needs_prior_proof" => ~invalid /\ processOK /\ (scotia = "skipped" \/ wealth = "skipped"))
Inv == TypeOK /\ SameReceipt /\ AllReported
StopsAfterDelivery == (~ENABLED Next) => phase = "delivered"

LEMMA Base == Init => Inv
  BY DEF Init, Inv, TypeOK, SameReceipt, AllReported, Outcomes, Summaries
LEMMA Step == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Confirm
  BY <1>1 DEF Confirm, Inv, TypeOK, SameReceipt, AllReported
<1>2. CASE CaptureScotia
  BY <1>2 DEF CaptureScotia, Inv, TypeOK, SameReceipt, AllReported
<1>3. CASE CaptureWealth
  BY <1>3 DEF CaptureWealth, Inv, TypeOK, SameReceipt, AllReported
<1>4. CASE RejectFrame
  BY <1>4 DEF RejectFrame, Inv, TypeOK, SameReceipt, AllReported
<1>5. CASE DropLog
  BY <1>5 DEF DropLog, Inv, TypeOK, SameReceipt, AllReported
<1>6. CASE Store
  BY <1>6 DEF Store, Reduce, Inv, TypeOK, SameReceipt, AllReported, Summaries
<1>7. CASE Consume
  BY <1>7 DEF Consume, Inv, TypeOK, SameReceipt, AllReported
<1>8. CASE UNCHANGED vars
  BY <1>8 DEF Inv, TypeOK, SameReceipt, AllReported, vars
<1>9. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next
THEOREM Safety == Spec => []Inv
  BY Base, Step, PTL DEF Spec
====
