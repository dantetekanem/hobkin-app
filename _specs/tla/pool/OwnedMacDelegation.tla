---- MODULE OwnedMacDelegation ----
\* models: packages/hobkin/src/cli/native-mac/parent.mjs, packages/hobkin/src/cli/native-mac/child.mjs, packages/hobkin/src/cli/native-mac/registry.mjs, packages/hobkin/src/cli/native-mac/worker.mjs, packages/hobkin/src/cli/owned-agent-lifecycle.mjs, packages/hobkin/src/cli/owned-agents.mjs
\* words: One helper call in a local Pi turn, and one competing worker. Losing the connection does not prove the Mac stopped.
EXTENDS Naturals, TLAPS

VARIABLES host, parent, current, stop, sends, payload, worker, rival, recipient
vars == <<host, parent, current, stop, sends, payload, worker, rival, recipient>>

\* current abstracts a live turn, installed owner, exact pairing and same grant generation. A
\* re-pair or opt-in after revocation is a different capability, never restored to this call.
TypeOK ==
  /\ host \in {"new","queued","ready","sent","received","published","joined","failed","cancelled","unknown","late"}
  /\ parent \in {"main","durable","other"} /\ current \in BOOLEAN /\ stop \in BOOLEAN
  /\ sends \in Nat /\ payload \in {"none","brief","source","unauthorized"}
  /\ worker \in {"new","running","clean","stopped","failed","uncertain"}
  /\ rival \in {"idle","busy","done"} /\ recipient \in {"none","main","durable","other"}
Init ==
  /\ host = "new" /\ parent \in {"main","durable","other"} /\ current \in BOOLEAN
  /\ stop = FALSE /\ sends = 0 /\ payload = "none"
  /\ worker = "new" /\ rival = "idle" /\ recipient = "none"

\* code: packages/hobkin/src/cli/owned-agent-lifecycle.mjs:127
\* words: A direct parent names a Mac authorized for this turn. A duplicate call id cannot create another child.
Admit ==
  /\ host = "new" /\ parent \in {"main","durable"} /\ current
  /\ host' = "queued"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:114
\* words: The helper receives local capacity and reserves its captured Mac.
Reserve ==
  /\ host = "queued" /\ current /\ ~stop
  /\ host' = "ready"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/parent.mjs:30
\* words: The owner, pairing or opt-in can disappear before the write or before publishing.
Revoke ==
  /\ current /\ current' = FALSE
  /\ UNCHANGED <<host,parent,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:62
\* words: One authorized write, after verification of the SSH peer, carries the brief without local files.
Send ==
  /\ host = "ready" /\ current /\ ~stop
  /\ host' = "sent" /\ sends' = sends + 1
  /\ payload' = IF current /\ ~stop THEN "brief" ELSE "unauthorized"
  /\ UNCHANGED <<parent,current,stop,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:86
\* words: A different coordinator, or a new turn after loss, competes for the same exclusive slot.
OtherStart ==
  /\ rival = "idle" /\ worker \notin {"running","uncertain"}
  /\ rival' = "busy"
  /\ UNCHANGED <<host,parent,current,stop,sends,payload,worker,recipient>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:99
\* words: A competing group that has drained can return the Mac.
OtherEnd ==
  /\ rival = "busy" /\ rival' = "done"
  /\ UNCHANGED <<host,parent,current,stop,sends,payload,worker,recipient>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:92
\* words: A sent request can reach the Mac even after Stop or connection loss. Only the slot owner starts.
Start ==
  /\ worker = "new" /\ sends = 1 /\ rival # "busy" /\ worker' = "running"
  /\ UNCHANGED <<host,parent,current,stop,sends,payload,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:96
\* words: Hard worker loss or missing cleanup confirmation leaves the Mac reserved.
Stranded ==
  /\ worker = "running" /\ worker' = "uncertain"
  /\ UNCHANGED <<host,parent,current,stop,sends,payload,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:109
\* words: The process group drained and a successful receipt was prepared.
Success ==
  /\ worker = "running" /\ worker' = "clean"
  /\ UNCHANGED <<host,parent,current,stop,sends,payload,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:114
\* words: A refusal before launch or a confirmed drain can return failure or a stop receipt.
NegativeReceipt ==
  /\ sends = 1 /\ worker \in {"new","running"} /\ worker' \in {"failed","stopped"}
  /\ UNCHANGED <<host,parent,current,stop,sends,payload,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:127
\* words: Cancellation closes the write and publication fences; it is not a remote acknowledgement.
Stop ==
  /\ ~stop /\ host \in {"queued","ready","sent","received"} /\ stop' = TRUE
  /\ UNCHANGED <<host,parent,current,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:72
\* words: Stop is confirmed before sending, or by a matching stopped receipt after sending.
ConfirmStop ==
  /\ stop /\ (host \in {"queued","ready"} \/ (host = "sent" /\ worker = "stopped"))
  /\ host' = "cancelled"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/owned-agents.mjs:88
\* words: A lost or mismatched reply, including uncertain cleanup, keeps child custody. No resubmission.
Lost ==
  /\ host = "sent" /\ host' = "unknown"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:81
\* words: The authenticated success confirms exit before any files are written locally.
Receive ==
  /\ host = "sent" /\ worker = "clean" /\ host' = "received"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:101
\* words: Stop raced a complete result. The process exited but nothing is published.
TooLate ==
  /\ host = "received" /\ stop /\ host' = "late"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:92
\* words: Check the original grant and owner on the same serialized line as validation and delivery.
Publish ==
  /\ host = "received" /\ current /\ ~stop /\ host' = "published"
  /\ recipient' = IF current THEN parent ELSE "other"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival>>

\* code: packages/hobkin/src/cli/owned-agent-lifecycle.mjs:147
\* words: Only this parent can join its published report. No second conversation.
Join ==
  /\ host = "published" /\ host' = "joined"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

\* code: packages/hobkin/src/cli/native-mac/child.mjs:120
\* words: Authorization, transport before write, remote failure or validation can fail without any fallback.
Fail ==
  /\ host \in {"new","queued","ready","received"} \/ (host = "sent" /\ worker \in {"failed","stopped"})
  /\ host' = "failed"
  /\ UNCHANGED <<parent,current,stop,sends,payload,worker,rival,recipient>>

Next == Admit \/ Reserve \/ Revoke \/ Send \/ OtherStart \/ OtherEnd \/ Start \/ Stranded \/ Success
        \/ NegativeReceipt \/ Stop \/ ConfirmStop \/ Lost \/ Receive \/ TooLate \/ Publish \/ Join \/ Fail
Spec == Init /\ [][Next]_vars

OneAuthorizedBrief ==
  /\ sends \in {0,1}
  /\ (host \in {"new","queued","ready"} => sends = 0)
  /\ (host \in {"queued","ready"} => parent # "other")
  /\ (sends = 0 => worker = "new" /\ payload = "none")
  /\ (sends = 1 => parent # "other" /\ payload = "brief")
  /\ (host \in {"sent","unknown","received","late","published","joined"} => sends = 1)
Exclusive == worker \in {"running","uncertain"} => rival # "busy"
SameParent ==
  /\ (host \in {"received","late","published","joined"} => worker = "clean")
  /\ (host \in {"published","joined"} => recipient = parent /\ ~stop)
  /\ (host \notin {"published","joined"} => recipient = "none")
NoFalseStop == host = "cancelled" => (stop /\ (sends = 0 \/ worker = "stopped"))
Safe == TypeOK /\ OneAuthorizedBrief /\ Exclusive /\ SameParent /\ NoFalseStop

LEMMA StartSafe == Init => Safe
  BY DEF Init, Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop

LEMMA StaySafe == Safe /\ [Next]_vars => Safe'
<1>1. Safe /\ Admit => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Admit
<1>2. Safe /\ Reserve => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Reserve
<1>3. Safe /\ Revoke => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Revoke
<1>4. Safe /\ Send => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Send
<1>5. Safe /\ OtherStart => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, OtherStart
<1>6. Safe /\ OtherEnd => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, OtherEnd
<1>7. Safe /\ Start => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Start
<1>8. Safe /\ Stranded => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Stranded
<1>9. Safe /\ Success => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Success
<1>10. Safe /\ NegativeReceipt => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, NegativeReceipt
<1>11. Safe /\ Stop => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Stop
<1>12. Safe /\ ConfirmStop => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, ConfirmStop
<1>13. Safe /\ Lost => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Lost
<1>14. Safe /\ Receive => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Receive
<1>15. Safe /\ TooLate => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, TooLate
<1>16. Safe /\ Publish => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Publish
<1>17. Safe /\ Join => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Join
<1>18. Safe /\ Fail => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, Fail
<1>19. Safe /\ UNCHANGED vars => Safe'
  BY DEF Safe, TypeOK, OneAuthorizedBrief, Exclusive, SameParent, NoFalseStop, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
  BY StartSafe, StaySafe, PTL DEF Spec
====
