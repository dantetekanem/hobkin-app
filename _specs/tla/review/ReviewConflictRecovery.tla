---- MODULE ReviewConflictRecovery ----
\* models: shared/review/conflict.ts, host/src/review/discuss.ts, host/src/review/reviews.ts
\* words: A serialized review-agent handoff is pinned to the conflict; a fresh review must match the supplied result commit.
EXTENDS Naturals, TLAPS
\* One review. Keys distinguish the full range, PR/local permission and destination.
\* A read and the dependent host guard are modeled at their validation point, not as a lock on Git.
\* sent counts deliveries of the same key since the last different receipt or agent end.
\* This does not model the agent's git operations, human choices or a crash during delivery.
\* outcome is a history tag so repeat, refusal and end each reach a new state in TLC. No guard reads it.
VARIABLES live, pending, permitted, receipt, sent, validSend, checked, reviewed, outcome
vars == <<live, pending, permitted, receipt, sent, validSend, checked, reviewed, outcome>>
Keys == {1,2}
Pins == Keys \cup {0}
Init == /\ live = 1 /\ pending = 0 /\ permitted = TRUE /\ outcome = 0
        /\ receipt = 0 /\ sent = 0 /\ validSend = TRUE /\ checked = 0 /\ reviewed = 0

\* code: host/src/review/discuss.ts:196
Press == /\ pending = 0 /\ pending' = live /\ outcome' = 0
         /\ UNCHANGED <<live, permitted, receipt, sent, validSend, checked, reviewed>>
\* code: host/src/review/discuss.ts:215
Change == /\ live' \in Keys /\ permitted' \in BOOLEAN
          /\ UNCHANGED <<pending, receipt, sent, validSend, checked, reviewed, outcome>>
\* code: host/src/review/discuss.ts:235
Repeat == /\ pending # 0 /\ receipt = pending /\ pending' = 0 /\ outcome' = 1
          /\ UNCHANGED <<live, permitted, receipt, sent, validSend, checked, reviewed>>
\* code: host/src/review/discuss.ts:238
Refuse == /\ pending # 0 /\ pending # receipt /\ pending' = 0 /\ outcome' = 2
          /\ UNCHANGED <<live, permitted, receipt, sent, validSend, checked, reviewed>>
\* Refuse includes an unsuccessful send. Only a successful handoff records a receipt.
\* code: host/src/review/discuss.ts:256
Deliver == /\ pending # 0 /\ pending # receipt /\ pending = live /\ permitted
           /\ receipt' = pending /\ pending' = 0 /\ outcome' = 3
           /\ sent' = IF receipt = pending THEN sent + 1 ELSE 1
           /\ validSend' = (permitted /\ live = pending)
           /\ UNCHANGED <<live, permitted, checked, reviewed>>
\* code: host/src/review/discuss.ts:266
End == /\ pending = 0 /\ receipt # 0 /\ receipt' = 0 /\ sent' = 0 /\ outcome' = 4
       /\ UNCHANGED <<live, pending, permitted, validSend, checked, reviewed>>
\* code: host/src/review/reviews.ts:1396
Again(result) == /\ result \in Keys /\ result = live /\ reviewed' = result /\ checked' = live
                 /\ UNCHANGED <<live, pending, permitted, receipt, sent, validSend, outcome>>
Next == Press \/ Change \/ Repeat \/ Refuse \/ Deliver \/ End \/ (\E h \in Keys : Again(h))
Spec == Init /\ [][Next]_vars
TypeOK == /\ live \in Keys /\ pending \in Pins /\ permitted \in BOOLEAN
          /\ receipt \in Pins /\ sent \in Nat /\ validSend \in BOOLEAN
          /\ checked \in Pins /\ reviewed \in Pins /\ outcome \in 0..4
Once == sent = (IF receipt = 0 THEN 0 ELSE 1)
Pinned == validSend /\ reviewed = checked
Inv == TypeOK /\ Once /\ Pinned
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Once, Pinned, Keys, Pins
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, Once, Pinned, Keys, Pins, Next, Press, Change, Repeat, Refuse, Deliver, End, Again, vars
THEOREM RecoverySafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
