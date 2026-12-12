---- MODULE SteeringReceiptPublication ----
\* models: packages/hobkin/src/cli/runner.mjs, packages/hobkin/src/cli/application.mjs, ui/src/features/hobkins/conversation.ts
\* words: A single queued note in a working turn. An exact admission can clear its Steer row on the next snapshot without waiting for a full rebuild. Eviction, turn termination and transport are outside this model.
EXTENDS TLAPS
\* packetBit abstracts whether a new snapshot was sent; it toggles on every publish.
VARIABLES admitted, delivered, source, packetBit
vars == <<admitted, delivered, source, packetBit>>

TypeOK == /\ admitted \in BOOLEAN /\ delivered \in BOOLEAN /\ packetBit \in BOOLEAN
          /\ source \in {"none", "activity", "full"}
NoFalseReceipt == delivered => admitted
Inv == TypeOK /\ NoFalseReceipt
Init == /\ admitted = FALSE /\ delivered = FALSE /\ source = "none" /\ packetBit = FALSE

\* code: packages/hobkin/src/cli/runner.mjs:971
Admit == /\ ~admitted /\ admitted' = TRUE /\ UNCHANGED <<delivered, source, packetBit>>
\* code: packages/hobkin/src/cli/application.mjs:768
PublishActivity == /\ delivered' = admitted /\ source' = "activity" /\ packetBit' = ~packetBit /\ UNCHANGED admitted
\* code: packages/hobkin/src/cli/application.mjs:1157
PublishFull == /\ delivered' = admitted /\ source' = "full" /\ packetBit' = ~packetBit /\ UNCHANGED admitted

Next == Admit \/ PublishActivity \/ PublishFull
Spec == Init /\ [][Next]_vars
ActivityFrameIsFresh == packetBit' # packetBit /\ source' = "activity" => delivered' = admitted
ActivityCarriesReceipt == [][ActivityFrameIsFresh]_vars

THEOREM Safety == Spec => []Inv
<1>1. Init => Inv BY DEF Init, Inv, TypeOK, NoFalseReceipt
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Admit => Inv' BY DEF Inv, TypeOK, NoFalseReceipt, Admit
  <2>2. Inv /\ PublishActivity => Inv' BY DEF Inv, TypeOK, NoFalseReceipt, PublishActivity
  <2>3. Inv /\ PublishFull => Inv' BY DEF Inv, TypeOK, NoFalseReceipt, PublishFull
  <2>4. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, NoFalseReceipt
  <2> QED BY <2>1, <2>2, <2>3, <2>4 DEF Next
<1> QED BY PTL, <1>1, <1>2 DEF Spec

THEOREM LiveUpdate == Spec => ActivityCarriesReceipt
<1>1. [Next]_vars => [ActivityFrameIsFresh]_vars
  BY DEF Next, Admit, PublishActivity, PublishFull, ActivityFrameIsFresh
<1> QED BY PTL, <1>1 DEF Spec, ActivityCarriesReceipt
====
