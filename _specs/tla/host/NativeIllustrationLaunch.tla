----------------------- MODULE NativeIllustrationLaunch -----------------------
\* models: host/src/blog-illustration.ts, host/src/agent-operator-seat.ts, ui/src/features/chat/illustration-submit.ts, src-tauri/src/lib.rs
\* words: Only the user's native submit makes a receipt; it is consumed once and starts only its pinned brief and folder.
EXTENDS TLAPS

CONSTANTS Tasks, NoTask
ASSUME NoTask \notin Tasks
VARIABLES verified, receipt, spent, current, result, replied, rejected
vars == <<verified, receipt, spent, current, result, replied, rejected>>

TypeOK == /\ verified \in Tasks \cup {NoTask}
          /\ receipt \in Tasks \cup {NoTask}
          /\ result \in Tasks \cup {NoTask}
          /\ spent \in BOOLEAN /\ current \in BOOLEAN /\ replied \in BOOLEAN /\ rejected \in BOOLEAN
Pinned == /\ (receipt # NoTask => receipt = verified /\ spent)
          /\ (result # NoTask => result = receipt /\ replied)
Inv == TypeOK /\ Pinned
Init == /\ verified = NoTask /\ receipt = NoTask /\ result = NoTask
        /\ spent = FALSE /\ current = TRUE /\ replied = FALSE /\ rejected = FALSE

\* code: ui/src/features/chat/illustration-submit.ts:7
HumanSubmit(t) == /\ verified = NoTask /\ verified' = t
                  /\ UNCHANGED <<receipt, spent, current, result, replied, rejected>>
\* code: ui/src/features/chat/illustration-submit.ts:7
RejectUntrusted == /\ ~rejected /\ rejected' = TRUE
                   /\ UNCHANGED <<verified, receipt, spent, current, result, replied>>
\* code: host/src/blog-illustration.ts:34
Consume == /\ verified \in Tasks /\ ~spent /\ current
           /\ spent' = TRUE /\ receipt' = verified
           /\ UNCHANGED <<verified, current, result, replied, rejected>>
\* code: host/src/host.ts:909
Invalidate == /\ current /\ current' = FALSE
              /\ UNCHANGED <<verified, receipt, spent, result, replied, rejected>>
\* code: packages/hobkin/src/cli/hobkins.mjs:622
Launch == /\ receipt \in Tasks /\ current /\ ~replied
          /\ result' = receipt /\ replied' = TRUE
          /\ UNCHANGED <<verified, receipt, spent, current, rejected>>
\* code: host/src/blog-illustration.ts:69
Refuse == /\ receipt \in Tasks /\ ~replied /\ replied' = TRUE
          /\ UNCHANGED <<verified, receipt, spent, current, result, rejected>>

Next == (\E t \in Tasks : HumanSubmit(t)) \/ RejectUntrusted \/ Consume \/ Invalidate \/ Launch \/ Refuse
Spec == Init /\ [][Next]_vars
NoReplay == [][(result # NoTask => result' = result) /\ (spent => spent')]_vars

THEOREM InitiallyPinned == Init => Inv
BY DEF Init, Inv, TypeOK, Pinned

THEOREM StepPinned == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, [Next]_vars PROVE Inv'
  <2>1. CASE \E t \in Tasks : HumanSubmit(t)
    BY <1>1, <2>1 DEF HumanSubmit, Inv, TypeOK, Pinned
  <2>2. CASE RejectUntrusted
    BY <1>1, <2>2 DEF RejectUntrusted, Inv, TypeOK, Pinned
  <2>3. CASE Consume
    BY <1>1, <2>3 DEF Consume, Inv, TypeOK, Pinned
  <2>4. CASE Invalidate
    BY <1>1, <2>4 DEF Invalidate, Inv, TypeOK, Pinned
  <2>5. CASE Launch
    BY <1>1, <2>5 DEF Launch, Inv, TypeOK, Pinned
  <2>6. CASE Refuse
    BY <1>1, <2>6 DEF Refuse, Inv, TypeOK, Pinned
  <2>7. CASE UNCHANGED vars
    BY <1>1, <2>7 DEF vars, Inv, TypeOK, Pinned
  <2>8. QED BY <1>1, <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7 DEF Next
<1>2. QED BY <1>1

THEOREM Spec => []Inv
BY InitiallyPinned, StepPinned, PTL DEF Spec
===============================================================================
