---- MODULE AgentStopRecovery ----
\* models: packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/runner.mjs, ui/src/features/work/store.ts
\* words: One marked user message, one captured local inbox and its window. A send may settle or be admitted during Stop. A failed or stale drain never proves unread. Force, disk durability and other conversations are outside this model.
EXTENDS Naturals, TLAPS
VARIABLES phase, sent, admitted, unread, live, copies
vars == <<phase, sent, admitted, unread, live, copies>>

TypeOK == /\ phase \in {"running", "draining", "cancel", "reply", "done"}
          /\ sent \in BOOLEAN /\ admitted \in BOOLEAN /\ unread \in BOOLEAN
          /\ live \in BOOLEAN /\ copies \in Nat
OnlyUnread == unread => sent /\ ~admitted /\ phase \in {"cancel", "reply", "done"}
Once == copies \in {0, 1} /\ (copies = 1 => unread /\ phase = "done")
Inv == TypeOK /\ OnlyUnread /\ Once
Init == /\ phase = "running" /\ sent = FALSE /\ admitted = FALSE /\ unread = FALSE /\ live = TRUE /\ copies = 0

\* code: packages/hobkin/src/cli/runner.mjs:963
Settle == /\ phase \in {"running", "draining"} /\ ~sent /\ sent' = TRUE
          /\ UNCHANGED <<phase, admitted, unread, live, copies>>
\* code: packages/hobkin/src/cli/runner.mjs:1071
Admit == /\ phase \in {"running", "draining"} /\ ~admitted /\ admitted' = TRUE
         /\ UNCHANGED <<phase, sent, unread, live, copies>>
\* code: packages/hobkin/src/cli/application.mjs:2075
Stop == /\ phase = "running" /\ phase' = "draining"
        /\ UNCHANGED <<sent, admitted, unread, live, copies>>
\* code: packages/hobkin/src/cli/runner.mjs:975
TakeBack == /\ phase = "draining" /\ sent /\ ~admitted
            /\ unread' = TRUE /\ phase' = "cancel" /\ UNCHANGED <<sent, admitted, live, copies>>
\* code: packages/hobkin/src/cli/application.mjs:2080
NoProof == /\ phase = "draining" /\ phase' = "cancel"
           /\ UNCHANGED <<sent, admitted, unread, live, copies>>
\* code: packages/hobkin/src/cli/application.mjs:2084
Cancel == /\ phase = "cancel" /\ phase' = "reply"
          /\ UNCHANGED <<sent, admitted, unread, live, copies>>
\* code: ui/src/features/work/store.ts:196
Disconnect == /\ live /\ live' = FALSE /\ UNCHANGED <<phase, sent, admitted, unread, copies>>
\* code: ui/src/features/work/store.ts:203
Receive == /\ phase = "reply" /\ phase' = "done"
           /\ copies' = IF live /\ unread THEN copies + 1 ELSE copies
           /\ UNCHANGED <<sent, admitted, unread, live>>

Next == Settle \/ Admit \/ Stop \/ TakeBack \/ NoProof \/ Cancel \/ Disconnect \/ Receive
Spec == Init /\ [][Next]_vars

THEOREM Safety == Spec => []Inv
<1>1. Init => Inv BY DEF Init, Inv, TypeOK, OnlyUnread, Once
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Settle => Inv' BY DEF Settle, Inv, TypeOK, OnlyUnread, Once
  <2>2. Inv /\ Admit => Inv' BY DEF Admit, Inv, TypeOK, OnlyUnread, Once
  <2>3. Inv /\ Stop => Inv' BY DEF Stop, Inv, TypeOK, OnlyUnread, Once
  <2>4. Inv /\ TakeBack => Inv' BY DEF TakeBack, Inv, TypeOK, OnlyUnread, Once
  <2>5. Inv /\ NoProof => Inv' BY DEF NoProof, Inv, TypeOK, OnlyUnread, Once
  <2>6. Inv /\ Cancel => Inv' BY DEF Cancel, Inv, TypeOK, OnlyUnread, Once
  <2>7. Inv /\ Disconnect => Inv' BY DEF Disconnect, Inv, TypeOK, OnlyUnread, Once
  <2>8. Inv /\ Receive => Inv' BY DEF Receive, Inv, TypeOK, OnlyUnread, Once
  <2>9. Inv /\ (UNCHANGED vars) => Inv' BY DEF vars, Inv, TypeOK, OnlyUnread, Once
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1> QED BY PTL, <1>1, <1>2 DEF Spec
====
