---- MODULE ReviewedHead ----
\* models: host/src/review/reviews.ts, host/src/review/agent-requests.ts, ui/src/features/review/verdict.ts
\* words: For a prepared review, neither an update order nor an old confirmation can authorize a changed commit.
EXTENDS Naturals, TLAPS
\* Keys model an exact range and target, not a patch-equivalence class. The separate
\* explicit skip of a never-prepared review is outside this workflow. Dispatch is the
\* final local check or host request; external queues and the Git operation are separate.
VARIABLES live, graph, offered, approved, sent, conflict, update
vars == <<live, graph, offered, approved, sent, conflict, update>>
Keys == {1,2}
Pins == Keys \cup {0}
Init == /\ live = 1 /\ graph = 1 /\ offered = 0 /\ approved = 0 /\ sent = 0
        /\ conflict \in BOOLEAN /\ update = 0
\* code: host/src/review/reviews.ts:2327
Preview == /\ sent = 0 /\ graph = live /\ ~conflict /\ update = 0
           /\ offered' = live /\ approved' = 0 /\ UNCHANGED <<live, graph, sent, conflict, update>>
\* code: ui/src/features/review/verdict.ts:95
Confirm == /\ sent = 0 /\ offered # 0 /\ approved' = offered
           /\ UNCHANGED <<live, graph, offered, sent, conflict, update>>
\* code: host/src/review/reviews.ts:2504
Conflict == /\ sent = 0 /\ ~conflict /\ conflict' = TRUE
            /\ UNCHANGED <<live, graph, offered, approved, sent, update>>
\* code: host/src/review/agent-requests.ts:98
RequestUpdate == /\ sent = 0 /\ graph = live /\ conflict /\ update = 0
                 /\ update' = live /\ offered' = 0 /\ approved' = 0
                 /\ UNCHANGED <<live, graph, sent, conflict>>
\* An external push can race either press; an update can also fail without changing code.
\* code: host/src/review/reviews.ts:2362
Move == /\ sent = 0 /\ live = 1 /\ live' = 2 /\ conflict' \in BOOLEAN /\ update' = 0
        /\ UNCHANGED <<graph, offered, approved, sent>>
\* code: host/src/review/reviews.ts:1386
Review == /\ sent = 0 /\ live # graph /\ graph' = live /\ offered' = 0 /\ approved' = 0
          /\ UNCHANGED <<live, sent, conflict, update>>
\* code: host/src/review/reviews.ts:2844
Dispatch == /\ sent = 0 /\ graph = live /\ approved = live /\ offered = live /\ ~conflict /\ update = 0
            /\ sent' = approved /\ UNCHANGED <<live, graph, offered, approved, conflict, update>>
Next == Preview \/ Confirm \/ Conflict \/ RequestUpdate \/ Move \/ Review \/ Dispatch
Spec == Init /\ [][Next]_vars
TypeOK == /\ live \in Keys /\ graph \in Keys /\ offered \in Pins /\ approved \in Pins
          /\ sent \in Pins /\ conflict \in BOOLEAN /\ update \in Pins
Current == sent # 0 => sent = live /\ sent = graph /\ sent = approved /\ sent = offered /\ ~conflict
NeverInherit == /\ (update # 0 => offered = 0 /\ approved = 0 /\ sent = 0 /\ conflict /\ update = live)
                /\ (approved # 0 => approved = offered /\ approved = graph)
                /\ (offered # 0 => offered = graph)
Inv == TypeOK /\ Current /\ NeverInherit
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Current, NeverInherit, Pins, Keys
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Next, Preview, Confirm, Conflict, RequestUpdate, Move, Review, Dispatch, vars, Inv, TypeOK, Current, NeverInherit, Pins, Keys
THEOREM ReviewedSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
