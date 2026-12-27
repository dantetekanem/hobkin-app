---- MODULE ReviewedHead ----
\* models: host/src/review/reviews.ts, host/src/review/sources.ts, host/src/review/agent-requests.ts, ui/src/features/review/verdict.ts
\* words: Neither a moved comparison nor a replacement review inherits an older approval or verdict receipt.
EXTENDS Naturals, TLAPS
\* One prepared review. Keys distinguish the original comparison, a push, a changed
\* merge base at the same head, and a retarget even at the same merge base. A move
\* here is observed locally. Remote queues and the explicit no-review skip are outside.
\* Dispatch freezes the comparison at the final check or host request. The review
\* opened later can differ while the accepted Work action's receipt is outstanding.
VARIABLES live, graph, offered, approved, sent, conflict, update, reading, opened, answered
vars == <<live, graph, offered, approved, sent, conflict, update, reading, opened, answered>>
Keys == {1,2,3,4}
Pins == Keys \cup {0}
Refused == 5
Init == /\ live = 1 /\ graph = 1 /\ offered = 0 /\ approved = 0 /\ sent = 0
        /\ conflict \in BOOLEAN /\ update = 0 /\ reading = 0 /\ opened = 1 /\ answered = 0
\* code: host/src/review/reviews.ts:2351
Preview == /\ sent = 0 /\ reading \in {0,Refused} /\ graph = live /\ ~conflict /\ update = 0
           /\ offered' = live /\ approved' = 0 /\ reading' = 0 /\ UNCHANGED <<live, graph, sent, conflict, update, opened, answered>>
\* code: ui/src/features/review/verdict.ts:95
Confirm == /\ sent = 0 /\ offered # 0 /\ approved' = offered
           /\ UNCHANGED <<live, graph, offered, sent, conflict, update, reading, opened, answered>>
\* code: host/src/review/reviews.ts:2570
Conflict == /\ sent = 0 /\ ~conflict /\ conflict' = TRUE
            /\ UNCHANGED <<live, graph, offered, approved, sent, update, reading, opened, answered>>
\* code: host/src/review/agent-requests.ts:98
RequestUpdate == /\ sent = 0 /\ graph = live /\ conflict /\ update = 0
                 /\ update' = live /\ offered' = 0 /\ approved' = 0
                 /\ UNCHANGED <<live, graph, sent, conflict, reading, opened, answered>>
\* code: host/src/review/sources.ts:236
Move == /\ sent = 0 /\ live = 1 /\ live' \in Keys \ {1} /\ conflict' \in BOOLEAN /\ update' = 0
        /\ UNCHANGED <<graph, offered, approved, sent, reading, opened, answered>>
\* code: host/src/review/reviews.ts:1616
Review == /\ sent = 0 /\ live # graph /\ graph' = live /\ opened' = live /\ offered' = 0 /\ approved' = 0
          /\ UNCHANGED <<live, sent, conflict, update, reading, answered>>
\* code: host/src/review/reviews.ts:2365
Compare == /\ sent = 0 /\ approved = graph /\ graph = live /\ reading = 0 /\ reading' = live
           /\ UNCHANGED <<live, graph, offered, approved, sent, conflict, update, opened, answered>>
\* code: host/src/review/sources.ts:255
Superseded == /\ reading \in Keys /\ reading # live /\ sent = 0 /\ reading' = Refused /\ offered' = 0 /\ approved' = 0
              /\ UNCHANGED <<live, graph, sent, conflict, update, opened, answered>>
\* code: host/src/review/reviews.ts:2914
Dispatch == /\ sent = 0 /\ reading = live /\ graph = live /\ approved = live /\ offered = live /\ ~conflict /\ update = 0
            /\ sent' = approved /\ UNCHANGED <<live, graph, offered, approved, conflict, update, reading, opened, answered>>
\* code: host/src/review/reviews.ts:1696
Replace == /\ sent # 0 /\ opened = sent /\ opened' \in Keys \ {sent}
           /\ UNCHANGED <<live, graph, offered, approved, sent, conflict, update, reading, answered>>
\* code: host/src/review/reviews.ts:2906
Receipt == /\ sent # 0 /\ answered = 0 /\ answered' = sent
           /\ UNCHANGED <<live, graph, offered, approved, sent, conflict, update, reading, opened>>
Next == Preview \/ Confirm \/ Conflict \/ RequestUpdate \/ Move \/ Review \/ Compare \/ Superseded \/ Dispatch \/ Replace \/ Receipt
Spec == Init /\ [][Next]_vars
TypeOK == /\ live \in Keys /\ graph \in Keys /\ offered \in Pins /\ approved \in Pins
          /\ sent \in Pins /\ conflict \in BOOLEAN /\ update \in Pins
          /\ reading \in Pins \cup {Refused} /\ opened \in Keys /\ answered \in Pins
Current == sent # 0 => sent = live /\ sent = graph /\ sent = approved /\ sent = offered /\ sent = reading /\ ~conflict
NeverInherit == /\ (update # 0 => offered = 0 /\ approved = 0 /\ sent = 0 /\ conflict /\ update = live)
                /\ (approved # 0 => approved = offered /\ approved = graph)
                /\ (offered # 0 => offered = graph)
OnlyAnswered == /\ (sent = 0 => opened = graph)
                /\ (answered # 0 => answered = sent /\ answered = approved)
Inv == TypeOK /\ Current /\ NeverInherit /\ OnlyAnswered
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Current, NeverInherit, OnlyAnswered, Pins, Keys, Refused
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Next, Preview, Confirm, Conflict, RequestUpdate, Move, Review, Compare, Superseded,
             Dispatch, Replace, Receipt, vars, Inv, TypeOK, Current, NeverInherit, OnlyAnswered, Pins, Keys, Refused
THEOREM ReviewedSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
