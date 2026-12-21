---- MODULE ReviewConflictRecovery ----
\* models: shared/review/conflict.ts, ui/src/features/review/panel/Evidence.tsx, host/src/review/discuss.ts, host/src/review/reviews.ts
\* words: An ordinary rebase and a force push each need confirmation of their own preview. Recovery is pinned to the live branch and comparison; a fresh review must match its result commit.
EXTENDS Naturals, TLAPS
\* One review. Keys distinguish range, branch, PR/local destination and ownership context.
\* permitted abstracts host checks at validation, not a lock on Git. The agent's Git
\* operations and crashes during delivery are outside this model.
\* sent counts deliveries since the last different receipt or agent end. outcome is
\* a history tag so cancel, repeat, refusal and end each reach a new state in TLC.
VARIABLES live, permitted, shown, pending, force, consent, receipt, leased, sent, validSend, checked, reviewed, outcome
vars == <<live, permitted, shown, pending, force, consent, receipt, leased, sent, validSend, checked, reviewed, outcome>>
Keys == {1,2}
Pins == Keys \cup {0}
Init == /\ live = 1 /\ permitted = TRUE /\ shown = 0 /\ pending = 0 /\ outcome = 0
        /\ force = FALSE /\ consent = 0 /\ receipt = 0 /\ leased = FALSE
        /\ sent = 0 /\ validSend = TRUE /\ checked = 0 /\ reviewed = 0

\* A shown choice encodes both the pinned comparison and whether a force push is being offered.
\* code: ui/src/features/review/panel/Evidence.tsx:46
ShowPush == /\ pending = 0 /\ shown = 0 /\ shown' = live /\ outcome' = 0 /\ force' = TRUE
            /\ UNCHANGED <<live, permitted, pending, consent, receipt, leased, sent, validSend, checked, reviewed>>
\* An offer from Submit, Checks, or the native prompt for a review agent.
\* code: host/src/review/agent-requests.ts:95
ShowUpdate == /\ pending = 0 /\ shown = 0 /\ shown' = live /\ outcome' = 0 /\ force' = FALSE
              /\ UNCHANGED <<live, permitted, pending, consent, receipt, leased, sent, validSend, checked, reviewed>>
\* code: ui/src/features/review/panel/Evidence.tsx:43
CancelPush == /\ shown # 0 /\ shown' = 0 /\ outcome' = 5
              /\ UNCHANGED <<live, permitted, pending, force, consent, receipt, leased, sent, validSend, checked, reviewed>>
\* code: ui/src/features/review/panel/Evidence.tsx:35
ConfirmPush == /\ pending = 0 /\ shown = live /\ force /\ consent' = shown /\ shown' = 0
               /\ pending' = live /\ force' = TRUE /\ outcome' = 0
               /\ UNCHANGED <<live, permitted, receipt, leased, sent, validSend, checked, reviewed>>
\* An ordinary conflict request cannot borrow the other action's authorization.
\* code: ui/src/features/review/panel/Evidence.tsx:57
ConfirmUpdate == /\ pending = 0 /\ shown = live /\ ~force /\ pending' = live /\ outcome' = 0 /\ force' = FALSE /\ consent' = shown /\ shown' = 0
         /\ UNCHANGED <<live, permitted, receipt, leased, sent, validSend, checked, reviewed>>
\* code: host/src/review/discuss.ts:216
Change == /\ live' \in Keys /\ permitted' \in BOOLEAN /\ shown' = IF live' = live THEN shown ELSE 0
          /\ UNCHANGED <<pending, force, consent, receipt, leased, sent, validSend, checked, reviewed, outcome>>
Same == receipt = pending /\ leased = force
Clear == pending' = 0 /\ force' = FALSE /\ consent' = 0
\* code: host/src/review/discuss.ts:241
Repeat == /\ pending # 0 /\ Same /\ Clear /\ outcome' = 1
          /\ UNCHANGED <<live, permitted, shown, receipt, leased, sent, validSend, checked, reviewed>>
\* Refuse includes an unsuccessful send. Only a successful handoff records a receipt.
\* code: host/src/review/discuss.ts:226
Refuse == /\ pending # 0 /\ ~Same /\ Clear /\ outcome' = 2
          /\ UNCHANGED <<live, permitted, shown, receipt, leased, sent, validSend, checked, reviewed>>
\* code: host/src/review/discuss.ts:262
Deliver == /\ pending # 0 /\ ~Same /\ pending = live /\ permitted
           /\ receipt' = pending /\ leased' = force /\ Clear /\ outcome' = 3
           /\ sent' = IF Same THEN sent + 1 ELSE 1
           /\ validSend' = (permitted /\ live = pending /\ consent = live)
           /\ UNCHANGED <<live, shown, permitted, checked, reviewed>>
\* code: host/src/review/discuss.ts:267
End == /\ pending = 0 /\ receipt # 0 /\ receipt' = 0 /\ leased' = FALSE /\ sent' = 0 /\ outcome' = 4
       /\ UNCHANGED <<live, shown, pending, force, consent, permitted, validSend, checked, reviewed>>
\* code: host/src/review/reviews.ts:1396
Again(result) == /\ result \in Keys /\ result = live /\ reviewed' = result /\ checked' = live
                 /\ UNCHANGED <<live, shown, pending, force, consent, permitted, receipt, leased, sent, validSend, outcome>>
Next == ShowPush \/ ShowUpdate \/ CancelPush \/ ConfirmPush \/ ConfirmUpdate \/ Change \/ Repeat \/ Refuse \/ Deliver \/ End \/ (\E h \in Keys : Again(h))
Spec == Init /\ [][Next]_vars
TypeOK == /\ live \in Keys /\ pending \in Pins /\ permitted \in BOOLEAN /\ shown \in Pins
          /\ force \in BOOLEAN /\ consent \in Pins /\ leased \in BOOLEAN
          /\ receipt \in Pins /\ sent \in Nat /\ validSend \in BOOLEAN
          /\ checked \in Pins /\ reviewed \in Pins /\ outcome \in 0..5
Once == sent = (IF receipt = 0 THEN 0 ELSE 1)
Confirmed == consent = pending
Pinned == validSend /\ reviewed = checked
Inv == TypeOK /\ Once /\ Pinned /\ Confirmed
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Once, Pinned, Confirmed, Keys, Pins
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, Once, Pinned, Confirmed, Keys, Pins, Next, ShowPush, ShowUpdate, CancelPush, ConfirmPush,
             ConfirmUpdate, Change, Same, Clear, Repeat, Refuse, Deliver, End, Again, vars
THEOREM RecoverySafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
