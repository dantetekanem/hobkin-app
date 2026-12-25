---- MODULE RestrictedSessions ----
\* models: packages/hobkin/src/cli/restricted-sessions.mjs
\* models: packages/hobkin/src/cli/readonly-answer.mjs
\* models: packages/hobkin/src/cli/hobkins.mjs
\* words: A durable may do ordinary work or answer without tools. A late reply never crosses a release or restart.
EXTENDS Naturals, TLAPS

\* Project one member of the atomically selected batch and one outstanding callback. Two distinct reservations suffice
\* to expose token reuse; fresh tokens are abstracted to successive integers. A repeat consultation is a new hold.
\* A volunteered follow-up atomically releases and claims ordinary work. ConferenceReturn checks that admission.
\* Scope is the relationship between the current room and this chat. Home is never "same".
\* "pinned" is an isolated report-only group; only the exact, completed reply
\* of this seat can be bound. Failed selections can release but cannot ask.
VARIABLES mode, epoch, pending, activeTurn, released, bad, recovered, discarded, scope, imported, policy, exact, bound
vars == <<mode, epoch, pending, activeTurn, released, bad, recovered, discarded, scope, imported, policy, exact, bound>>
Init == /\ mode = "idle" /\ epoch = 0 /\ pending = 0 /\ activeTurn = FALSE /\ released = 0
        /\ bad = FALSE /\ recovered = FALSE /\ discarded = FALSE
        /\ scope = "none" /\ imported = FALSE /\ policy = "clean" /\ exact = FALSE /\ bound = FALSE

\* code: packages/hobkin/src/cli/restricted-sessions.mjs:137
Reserve == /\ mode = "idle" /\ epoch < 2 /\ mode' = "held" /\ epoch' = epoch + 1
           /\ scope' \in {"same", "other", "none"} /\ policy' \in {"prior","pinned","clean"}
           /\ imported' = (scope' = "same" /\ policy' = "prior")
           /\ exact' \in BOOLEAN /\ bound' = FALSE
           /\ UNCHANGED <<pending, activeTurn, released, bad, recovered, discarded>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:195
Bind == /\ mode = "held" /\ policy = "pinned" /\ scope = "same" /\ exact /\ ~bound
        /\ bound' = TRUE
        /\ UNCHANGED <<mode,epoch,pending,activeTurn,released,bad,recovered,discarded,scope,imported,policy,exact>>
\* code: packages/hobkin/src/cli/hobkins.mjs:548
Work == /\ mode = "idle" /\ mode' = "working" /\ bad' = (bad \/ released # epoch \/ activeTurn)
        /\ UNCHANGED <<epoch, pending, activeTurn, released, recovered, discarded, scope, imported, policy, exact, bound>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1260
Ask == /\ mode = "held" /\ pending = 0 /\ ~activeTurn /\ pending' = epoch /\ activeTurn' = TRUE
       /\ (policy = "pinned" => bound)
       /\ bad' = (bad \/ (imported /\ scope # "same") \/ (bound /\ (~exact \/ imported \/ scope # "same")))
       /\ UNCHANGED <<mode, epoch, released, recovered, discarded, scope, imported, policy, exact, bound>>
\* code: packages/hobkin/src/cli/hobkins.mjs:1341
Receive == /\ mode = "held" /\ pending = epoch /\ pending # 0 /\ pending' = 0 /\ activeTurn' = FALSE
           /\ bad' = (bad \/ pending <= released)
           /\ UNCHANGED <<mode, epoch, released, recovered, discarded, scope, imported, policy, exact, bound>>
\* A provider deadline can discard an outstanding reply without impersonating
\* a release or accepting a late answer. The clock value is tested at dispatch.
\* code: packages/hobkin/src/cli/readonly-answer.mjs:120
ReplyTimeout == /\ mode = "held" /\ pending = epoch /\ pending # 0
                /\ pending' = 0 /\ activeTurn' = FALSE /\ discarded' = TRUE
                /\ UNCHANGED <<mode, epoch, released, bad, recovered, scope, imported, policy, exact, bound>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:250
Revoke == /\ mode = "held" /\ mode' = "stopping"
          /\ UNCHANGED <<epoch, pending, activeTurn, released, bad, recovered, discarded, scope, imported, policy, exact, bound>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:251
Release == /\ mode = "stopping" /\ pending = 0 /\ ~activeTurn /\ mode' \in {"idle", "working"} /\ released' = epoch
           /\ (policy = "pinned" => mode' = "idle")
           /\ scope' = "none" /\ imported' = FALSE /\ bound' = FALSE /\ policy' = "clean" /\ exact' = FALSE
           /\ UNCHANGED <<epoch, pending, activeTurn, bad, recovered, discarded>>
\* code: packages/hobkin/src/cli/hobkins.mjs:563
Recover == /\ mode \in {"held", "stopping"} /\ mode' = "idle" /\ released' = epoch /\ activeTurn' = FALSE
           /\ scope' = "none" /\ imported' = FALSE /\ bound' = FALSE /\ policy' = "clean" /\ exact' = FALSE
           /\ recovered' = TRUE /\ UNCHANGED <<epoch, pending, bad, discarded>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:176
Drop == /\ pending # 0 /\ (mode # "held" \/ pending # epoch) /\ pending' = 0 /\ activeTurn' = FALSE /\ discarded' = TRUE
        /\ UNCHANGED <<mode, epoch, released, bad, recovered, scope, imported, policy, exact, bound>>

Next == Reserve \/ Bind \/ Work \/ Ask \/ Receive \/ ReplyTimeout \/ Revoke \/ Release \/ Recover \/ Drop
Spec == Init /\ [][Next]_vars
TypeOK == /\ mode \in {"idle", "working", "held", "stopping"} /\ epoch \in 0..2 /\ pending \in 0..2
          /\ activeTurn \in BOOLEAN
          /\ released \in 0..2 /\ bad \in BOOLEAN /\ recovered \in BOOLEAN /\ discarded \in BOOLEAN
          /\ scope \in {"same", "other", "none"} /\ imported \in BOOLEAN
          /\ policy \in {"prior","pinned","clean"} /\ exact \in BOOLEAN /\ bound \in BOOLEAN
Exclusive == /\ ~bad /\ released <= epoch /\ pending <= epoch
             /\ (activeTurn => pending = epoch /\ pending # 0 /\ mode \in {"held", "stopping"})
             /\ (imported => scope = "same" /\ mode \in {"held", "stopping"} /\ policy = "prior")
             /\ (bound => policy = "pinned" /\ scope = "same" /\ exact /\ ~imported /\ mode \in {"held","stopping"})
             /\ (mode \in {"idle", "working"} => released = epoch /\ ~activeTurn)
             /\ (mode \in {"held", "stopping"} => released < epoch)
Inv == TypeOK /\ Exclusive
THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY DEF Init, Inv, TypeOK, Exclusive
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Reserve => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Reserve
  <2>2. Inv /\ Work => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Work
  <2>3. Inv /\ Ask => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Ask
  <2>4. Inv /\ Receive => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Receive
  <2>5. Inv /\ Revoke => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Revoke
  <2>6. Inv /\ Release => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Release
  <2>7. Inv /\ Recover => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Recover
  <2>8. Inv /\ Drop => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Drop
  <2>9. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, Exclusive, TypeOK
  <2>10. Inv /\ Bind => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Bind
  <2>11. Inv /\ ReplyTimeout => Inv' BY SMT DEF Inv, TypeOK, Exclusive, ReplyTimeout
  <2>12. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
