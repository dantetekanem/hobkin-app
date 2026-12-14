---- MODULE ReviewAutomaticHead ----
\* models: host/src/review/reviews.ts, host/src/review/seat.ts, host/src/review/store.ts
\* words: One selected automatic pull review with a known head, at most three successive distinct heads, and no manual requests or failures.
EXTENDS Naturals, TLAPS
\* words: Track the observed head, waiting and active work, the last head made ready, the quiet period and coverage history.
VARIABLES head, queued, running, written, quiet, history
\* words: These fields constitute the modeled state.
vars == <<head, queued, running, written, quiet, history>>
\* words: The first observed head has not been queued or made ready.
Init == /\ head = 1 /\ queued = 0 /\ running = 0 /\ written = 0 /\ quiet = FALSE /\ history = {}
\* words: Zero means no head in that slot; history records actions without affecting their guards.
TypeOK == /\ head \in 1..3 /\ queued \in 0..3 /\ running \in 0..3 /\ written \in 0..3 /\ quiet \in BOOLEAN
          /\ history \subseteq {"skip", "retired", "published", "wake"}
\* code: host/src/review/reviews.ts:3496
\* words: Queue the selected head once its quiet period has passed.
Queue == /\ queued = 0 /\ running = 0 /\ ~quiet /\ written # head /\ queued' = head
         /\ UNCHANGED <<head, running, written, quiet, history>>
\* code: host/src/review/reviews.ts:1453
\* words: The worker adopts the waiting head; a live lookup that sees a new head is represented by Move.
Claim == /\ queued # 0 /\ running = 0 /\ running' = queued /\ queued' = 0
         /\ UNCHANGED <<head, written, quiet, history>>
\* code: host/src/review/reviews.ts:3151
\* words: A newly observed head retires outdated queued work and starts the quiet period.
Move == /\ head < 3 /\ head' = head + 1 /\ queued' = 0 /\ quiet' = TRUE
        /\ history' = (IF queued # 0 THEN history \cup {"retired"} ELSE history)
        /\ UNCHANGED <<running, written>>
\* code: host/src/review/reviews.ts:3164
\* words: The scheduled wake lets the watcher consider this head again.
Wake == /\ quiet /\ quiet' = FALSE /\ history' = history \cup {"wake"} /\ UNCHANGED <<head, queued, running, written>>
\* code: host/src/review/reviews.ts:1578
\* words: An obsolete completion does not become the ready review, even if its graph was stored under the old commit.
Discard == /\ running # 0 /\ running # head /\ running' = 0 /\ history' = history \cup {"skip"}
           /\ UNCHANGED <<head, queued, written, quiet>>
\* code: host/src/review/reviews.ts:1583
\* words: Make a current graph ready, collapsing cached and newly drawn graphs to the same guarded transition.
Publish == /\ running = head /\ written' = head /\ running' = 0 /\ history' = history \cup {"published"}
           /\ UNCHANGED <<head, queued, quiet>>
\* words: One event from the automatic pull review lifecycle may advance the state.
Next == Queue \/ Claim \/ Move \/ Wake \/ Discard \/ Publish
\* words: Start in the initial automatic pull review state, then take modeled events or leave the state unchanged.
Spec == Init /\ [][Next]_vars
\* words: A waiting review is never for a previous observed head.
NoStaleQueued == queued = 0 \/ queued = head
\* words: If a different review becomes ready, it is for the head current in that step; old graphs may remain in storage.
NeverPublishOld == [][written' # written => written' = head']_vars

\* words: The initial state has no stale queue entry, and every action or stutter keeps it that way.
THEOREM QueueSafety == Spec => []NoStaleQueued
<1>1. Init => NoStaleQueued
  BY DEF Init, NoStaleQueued
<1>2. NoStaleQueued /\ [Next]_vars => NoStaleQueued'
  BY DEF Next, vars, NoStaleQueued, Queue, Claim, Move, Wake, Discard, Publish
<1> QED BY <1>1, <1>2, PTL DEF Spec

\* words: Every action or stutter either leaves the ready head alone or publishes the current observed head.
THEOREM PublicationSafety == Spec => NeverPublishOld
<1>1. [Next]_vars => [written' # written => written' = head']_vars
  BY DEF Next, vars, Queue, Claim, Move, Wake, Discard, Publish
<1> QED BY <1>1, PTL DEF Spec, NeverPublishOld
====
