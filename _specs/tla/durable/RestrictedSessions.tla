---- MODULE RestrictedSessions ----
\* models: packages/hobkin/src/cli/restricted-sessions.mjs
\* models: packages/hobkin/src/cli/hobkins.mjs
\* words: A durable may do ordinary work or answer without tools. A late reply never crosses a release or restart.
EXTENDS Naturals, TLAPS

\* Project one member of the atomically selected batch and one outstanding callback. Two distinct reservations suffice
\* to expose token reuse; fresh tokens are abstracted to successive integers. A repeat consultation is a new hold.
\* A volunteered follow-up atomically releases and claims ordinary work. ConferenceReturn checks that admission.
\* Scope is the relationship between the current room and this chat. Home is never "same".
VARIABLES mode, epoch, pending, released, bad, recovered, discarded, scope, imported
vars == <<mode, epoch, pending, released, bad, recovered, discarded, scope, imported>>
Init == /\ mode = "idle" /\ epoch = 0 /\ pending = 0 /\ released = 0
        /\ bad = FALSE /\ recovered = FALSE /\ discarded = FALSE
        /\ scope = "none" /\ imported = FALSE

\* code: packages/hobkin/src/cli/restricted-sessions.mjs:101
Reserve == /\ mode = "idle" /\ epoch < 2 /\ mode' = "held" /\ epoch' = epoch + 1
           /\ scope' \in {"same", "other", "none"} /\ imported' = (scope' = "same")
           /\ UNCHANGED <<pending, released, bad, recovered, discarded>>
\* code: packages/hobkin/src/cli/hobkins.mjs:548
Work == /\ mode = "idle" /\ mode' = "working" /\ bad' = (bad \/ released # epoch)
        /\ UNCHANGED <<epoch, pending, released, recovered, discarded, scope, imported>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:121
Ask == /\ mode = "held" /\ pending = 0 /\ pending' = epoch
       /\ bad' = (bad \/ (imported /\ scope # "same"))
       /\ UNCHANGED <<mode, epoch, released, recovered, discarded, scope, imported>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:128
Receive == /\ mode = "held" /\ pending = epoch /\ pending # 0 /\ pending' = 0
           /\ bad' = (bad \/ pending <= released)
           /\ UNCHANGED <<mode, epoch, released, recovered, discarded, scope, imported>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:143
Revoke == /\ mode = "held" /\ mode' = "stopping"
          /\ UNCHANGED <<epoch, pending, released, bad, recovered, discarded, scope, imported>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:157
Release == /\ mode = "stopping" /\ mode' \in {"idle", "working"} /\ released' = epoch
           /\ scope' = "none" /\ imported' = FALSE
           /\ UNCHANGED <<epoch, pending, bad, recovered, discarded>>
\* code: packages/hobkin/src/cli/hobkins.mjs:563
Recover == /\ mode \in {"held", "stopping"} /\ mode' = "idle" /\ released' = epoch
           /\ scope' = "none" /\ imported' = FALSE
           /\ recovered' = TRUE /\ UNCHANGED <<epoch, pending, bad, discarded>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:127
Drop == /\ pending # 0 /\ (mode # "held" \/ pending # epoch) /\ pending' = 0 /\ discarded' = TRUE
        /\ UNCHANGED <<mode, epoch, released, bad, recovered, scope, imported>>

Next == Reserve \/ Work \/ Ask \/ Receive \/ Revoke \/ Release \/ Recover \/ Drop
Spec == Init /\ [][Next]_vars
TypeOK == /\ mode \in {"idle", "working", "held", "stopping"} /\ epoch \in 0..2 /\ pending \in 0..2
          /\ released \in 0..2 /\ bad \in BOOLEAN /\ recovered \in BOOLEAN /\ discarded \in BOOLEAN
          /\ scope \in {"same", "other", "none"} /\ imported \in BOOLEAN
Exclusive == /\ ~bad /\ released <= epoch /\ pending <= epoch
             /\ (imported => scope = "same" /\ mode \in {"held", "stopping"})
             /\ (mode \in {"idle", "working"} => released = epoch)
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
  <2>10. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
