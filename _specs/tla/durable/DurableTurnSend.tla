---- MODULE DurableTurnSend ----
\* models: packages/hobkin/src/cli/hobkins.mjs
\* models: packages/hobkin/src/cli/runner.mjs
\* models: host/src/host.ts
\* words: One window send can steer or reserve the next turn, never both. A refused draft cannot be delivered later.
EXTENDS Naturals, TLAPS

\* One local send from entry until disposition. A different manual winner, Stop,
\* disconnect, end/reopen or changed binding invalidates this send. Release means
\* successful completion. Known non-delivery is distinct from a lost acknowledgement.
\* Time is abstract: admission ticks up to the real limit; release or expiry can win.
VARIABLES phase, pc, valid, tries, writes, stale
vars == <<phase, pc, valid, tries, writes, stale>>
Pending == pc \in {"send", "hold", "reserve"}
Init == /\ phase = "starting" /\ pc = "send" /\ valid = TRUE
        /\ tries = 0 /\ writes = 0 /\ stale = FALSE

\* code: packages/hobkin/src/cli/hobkins.mjs:1166
Yield == /\ phase = "starting" /\ pc = "send" /\ tries < 39
         /\ tries' = tries + 1 /\ UNCHANGED <<phase, pc, valid, writes, stale>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1364
Ready == /\ phase = "starting" /\ phase' = "open"
         /\ UNCHANGED <<pc, valid, tries, writes, stale>>
\* code: packages/hobkin/src/cli/runner.mjs:986
CloseInput == /\ phase \in {"starting", "open"} /\ phase' = "closed"
              /\ UNCHANGED <<pc, valid, tries, writes, stale>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1159
Hold == /\ pc = "send" /\ phase = "closed" /\ pc' = "hold"
        /\ UNCHANGED <<phase, valid, tries, writes, stale>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1535
Release == /\ phase = "closed" /\ phase' = "waiting"
           /\ UNCHANGED <<pc, valid, tries, writes, stale>>
\* code: host/src/host.ts:3263
Invalidate == /\ Pending /\ valid /\ valid' = FALSE
              /\ UNCHANGED <<phase, pc, tries, writes, stale>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1121
ObserveWaiting == /\ phase = "waiting" /\ pc \in {"send", "hold"} /\ valid
                  /\ pc' = "reserve" /\ UNCHANGED <<phase, valid, tries, writes, stale>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1129
Start == /\ phase = "waiting" /\ pc = "reserve" /\ valid
         /\ phase' = "next" /\ pc' = "started" /\ writes' = writes + 1
         /\ stale' = (stale \/ ~valid) /\ UNCHANGED <<valid, tries>>
\* code: packages/hobkin/src/cli/runner.mjs:959
Steer == /\ phase = "open" /\ pc = "send" /\ valid
         /\ pc' = "queued" /\ writes' = writes + 1 /\ stale' = (stale \/ ~valid)
         /\ UNCHANGED <<phase, valid, tries>>
\* code: packages/hobkin/src/cli/runner.mjs:1114
Receipt == /\ pc = "queued" /\ pc' = "read"
           /\ UNCHANGED <<phase, valid, tries, writes, stale>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1156
Unknown == /\ phase = "open" /\ pc = "send" /\ valid
           /\ pc' = "unknown" /\ writes' \in {writes, writes + 1}
           /\ stale' = (stale \/ ~valid) /\ UNCHANGED <<phase, valid, tries>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1160
Refuse == /\ Pending /\ (~valid \/ pc = "hold" \/ (phase = "starting" /\ tries = 39))
          /\ pc' = "draft" /\ UNCHANGED <<phase, valid, tries, writes, stale>>
\* Both mail and scheduled/background wakes must leave the slot for a pending human send.
\* code: packages/hobkin/src/cli/hobkins.mjs:1207
Wake == /\ phase = "waiting" /\ ~Pending /\ phase' = "automatic"
        /\ UNCHANGED <<pc, valid, tries, writes, stale>>

Next == Yield \/ Ready \/ CloseInput \/ Hold \/ Release \/ Invalidate \/ ObserveWaiting
        \/ Start \/ Steer \/ Receipt \/ Unknown \/ Refuse \/ Wake
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"starting", "open", "closed", "waiting", "next", "automatic"}
          /\ pc \in {"send", "hold", "reserve", "started", "queued", "read", "unknown", "draft"}
          /\ valid \in BOOLEAN /\ stale \in BOOLEAN /\ tries \in 0..39 /\ writes \in 0..1
Delivery == /\ ~stale /\ ((Pending \/ pc = "draft") => writes = 0)
            /\ (pc \in {"started", "queued", "read"} => writes = 1)
            /\ (phase = "automatic" => ~Pending)
            /\ (pc = "reserve" => phase = "waiting")
Inv == TypeOK /\ Delivery
THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Delivery, Pending
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Yield => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Yield
  <2>2. Inv /\ Ready => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Ready
  <2>3. Inv /\ CloseInput => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, CloseInput
  <2>4. Inv /\ Hold => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Hold
  <2>5. Inv /\ Release => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Release
  <2>6. Inv /\ Invalidate => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Invalidate
  <2>7. Inv /\ ObserveWaiting => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, ObserveWaiting
  <2>8. Inv /\ Start => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Start
  <2>9. Inv /\ Steer => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Steer
  <2>10. Inv /\ Receipt => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Receipt
  <2>11. Inv /\ Unknown => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Unknown
  <2>12. Inv /\ Refuse => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Refuse
  <2>13. Inv /\ Wake => Inv' BY SMT DEF Inv, TypeOK, Delivery, Pending, Wake
  <2>14. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Delivery, Pending
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14 DEF Next
<1> QED BY <1>1, <1>2, PTL DEF Spec
====
