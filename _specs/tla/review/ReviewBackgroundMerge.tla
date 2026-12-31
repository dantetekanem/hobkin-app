---- MODULE ReviewBackgroundMerge ----
\* models: host/src/review/merge-queue.ts, host/src/review/reviews.ts, shared/review/status.ts
\* words: Confirmed approve-and-merge orders serialize FIFO per repository in the background, spawn at most one conflict-fix agent per order, and advance the queue cleanly after merge, remote wait, failure, or shutdown.
EXTENDS Naturals, TLAPS

CONSTANTS Reviews, None
ASSUME NoneNotReview == None \notin Reviews

States == {"idle", "queued", "merging", "fixing", "waiting", "merged", "failed"}

VARIABLES state, active, qHead, qTail, agentCount, confirmed, everRetried, everClosed
vars == <<state, active, qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

TypeOK ==
  /\ state \in [Reviews -> States]
  /\ active \in Reviews \cup {None}
  /\ qHead \in Reviews \cup {None}
  /\ qTail \in Reviews \cup {None}
  /\ agentCount \in [Reviews -> 0..1]
  /\ confirmed \in [Reviews -> BOOLEAN]
  /\ everRetried \in BOOLEAN
  /\ everClosed \in BOOLEAN

\* words: Every review starts idle with an empty repository merge queue and no spawned conflict agents.
Init ==
  /\ state = [r \in Reviews |-> "idle"]
  /\ active = None
  /\ qHead = None
  /\ qTail = None
  /\ agentCount = [r \in Reviews |-> 0]
  /\ confirmed = [r \in Reviews |-> FALSE]
  /\ everRetried = FALSE
  /\ everClosed = FALSE

\* words: A confirmed approve-and-merge enters the repository FIFO queue immediately with merging/queued status.
\* code: host/src/review/merge-queue.ts:191
Enqueue(r) ==
  /\ ~everClosed
  /\ state[r] = "idle"
  /\ qTail = None
  /\ state' = [state EXCEPT ![r] = "queued"]
  /\ confirmed' = [confirmed EXCEPT ![r] = TRUE]
  /\ agentCount' = [agentCount EXCEPT ![r] = 0]
  /\ IF qHead = None
     THEN qHead' = r /\ qTail' = None
     ELSE qHead' = qHead /\ qTail' = r
  /\ UNCHANGED <<active, everRetried, everClosed>>

\* words: A failed merge order can be re-confirmed and queued again with a fresh single-agent budget.
\* code: host/src/review/merge-queue.ts:191
Retry(r) ==
  /\ ~everClosed
  /\ ~everRetried
  /\ state[r] = "failed"
  /\ qTail = None
  /\ state' = [state EXCEPT ![r] = "queued"]
  /\ agentCount' = [agentCount EXCEPT ![r] = 0]
  /\ everRetried' = TRUE
  /\ IF qHead = None
     THEN qHead' = r /\ qTail' = None
     ELSE qHead' = qHead /\ qTail' = r
  /\ UNCHANGED <<active, confirmed, everClosed>>

\* words: When the repository slot is free, the oldest queued merge order moves to active merging.
\* code: host/src/review/merge-queue.ts:282
Dequeue ==
  /\ ~everClosed
  /\ active = None
  /\ qHead # None
  /\ active' = qHead
  /\ state' = [state EXCEPT ![qHead] = "merging"]
  /\ qHead' = qTail
  /\ qTail' = None
  /\ UNCHANGED <<agentCount, confirmed, everRetried, everClosed>>

\* words: A clean background merge completes and releases the repository queue slot.
\* code: host/src/review/merge-queue.ts:309
MergeClean ==
  /\ active # None
  /\ state[active] = "merging"
  /\ state' = [state EXCEPT ![active] = "merged"]
  /\ active' = None
  /\ UNCHANGED <<qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

\* words: A remote merge queue or named code host takes ownership of the merge and releases the slot.
\* code: host/src/review/merge-queue.ts:307
MergeWaitsRemote ==
  /\ active # None
  /\ state[active] = "merging"
  /\ state' = [state EXCEPT ![active] = "waiting"]
  /\ active' = None
  /\ UNCHANGED <<qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

\* words: A conflict or stale base automatically spawns at most one conflict-fix agent for the active order.
\* code: host/src/review/merge-queue.ts:346
SpawnConflictAgent ==
  /\ ~everClosed
  /\ active # None
  /\ state[active] = "merging"
  /\ agentCount[active] = 0
  /\ state' = [state EXCEPT ![active] = "fixing"]
  /\ agentCount' = [agentCount EXCEPT ![active] = 1]
  /\ UNCHANGED <<active, qHead, qTail, confirmed, everRetried, everClosed>>

\* words: A non-fixable refusal marks the order failed and releases the slot so later items proceed.
\* code: host/src/review/merge-queue.ts:319
FailDirect ==
  /\ active # None
  /\ state[active] = "merging"
  /\ state' = [state EXCEPT ![active] = "failed"]
  /\ active' = None
  /\ UNCHANGED <<qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

\* words: After the conflict-fix agent resolves conflicts and checks pass, the order merges and frees the slot.
\* code: host/src/review/merge-queue.ts:366
FixMerged ==
  /\ active # None
  /\ state[active] = "fixing"
  /\ state' = [state EXCEPT ![active] = "merged"]
  /\ active' = None
  /\ UNCHANGED <<qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

\* words: After conflict resolution, a remote merge queue may take ownership and release the slot.
\* code: host/src/review/merge-queue.ts:367
FixWaitsRemote ==
  /\ active # None
  /\ state[active] = "fixing"
  /\ state' = [state EXCEPT ![active] = "waiting"]
  /\ active' = None
  /\ UNCHANGED <<qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

\* words: If the conflict-fix agent stops blocked or tests fail, the order fails cleanly and frees the slot.
\* code: host/src/review/merge-queue.ts:368
FixFailed ==
  /\ active # None
  /\ state[active] = "fixing"
  /\ state' = [state EXCEPT ![active] = "failed"]
  /\ active' = None
  /\ UNCHANGED <<qHead, qTail, agentCount, confirmed, everRetried, everClosed>>

\* words: Host shutdown cancels unstarted queued entries cleanly without leaving zombie locks.
\* code: host/src/review/merge-queue.ts:219
CloseQueue ==
  /\ ~everClosed
  /\ qHead # None
  /\ everClosed' = TRUE
  /\ state' = [r \in Reviews |-> IF state[r] = "queued" THEN "failed" ELSE state[r]]
  /\ qHead' = None
  /\ qTail' = None
  /\ UNCHANGED <<active, agentCount, confirmed, everRetried>>

Next ==
  \/ \E r \in Reviews : Enqueue(r)
  \/ \E r \in Reviews : Retry(r)
  \/ Dequeue
  \/ MergeClean
  \/ MergeWaitsRemote
  \/ SpawnConflictAgent
  \/ FailDirect
  \/ FixMerged
  \/ FixWaitsRemote
  \/ FixFailed
  \/ CloseQueue

Spec == Init /\ [][Next]_vars

\* words: At most one review per repository is actively merging or fixing conflicts at any instant.
AtMostOneActive ==
  /\ \A r \in Reviews : (state[r] \in {"merging", "fixing"}) <=> (active = r)
  /\ active # None => state[active] \in {"merging", "fixing"}

\* words: The FIFO waiting queue holds distinct queued reviews disjoint from the active slot.
QueueConsistency ==
  /\ (qTail # None => qHead # None /\ qTail # qHead)
  /\ (active # None => active # qHead /\ active # qTail)
  /\ \A r \in Reviews : state[r] = "queued" <=> (r = qHead \/ r = qTail)

\* words: No review enters the background merge queue or completes without user confirmation.
ConfirmedBeforeWork ==
  \A r \in Reviews : state[r] # "idle" => confirmed[r]

\* words: At most one conflict-fix agent is spawned per merge attempt, and none while idle or queued.
AtMostOneAgentPerOrder ==
  \A r \in Reviews :
    /\ (state[r] = "fixing" => agentCount[r] = 1)
    /\ (state[r] \in {"idle", "queued"} => agentCount[r] = 0)

Inv == TypeOK /\ AtMostOneActive /\ QueueConsistency /\ ConfirmedBeforeWork /\ AtMostOneAgentPerOrder

LEMMA Initial == Init => Inv
  BY NoneNotReview DEF Init, Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder

LEMMA Step == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE \E r \in Reviews : Enqueue(r)
  BY <1>1, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, Enqueue
<1>2. CASE \E r \in Reviews : Retry(r)
  BY <1>2, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, Retry
<1>3. CASE Dequeue
  BY <1>3, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, Dequeue
<1>4. CASE MergeClean
  BY <1>4, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, MergeClean
<1>5. CASE MergeWaitsRemote
  BY <1>5, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, MergeWaitsRemote
<1>6. CASE SpawnConflictAgent
  BY <1>6, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, SpawnConflictAgent
<1>7. CASE FailDirect
  BY <1>7, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, FailDirect
<1>8. CASE FixMerged
  BY <1>8, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, FixMerged
<1>9. CASE FixWaitsRemote
  BY <1>9, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, FixWaitsRemote
<1>10. CASE FixFailed
  BY <1>10, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, FixFailed
<1>11. CASE CloseQueue
  BY <1>11, NoneNotReview DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, CloseQueue
<1>12. CASE UNCHANGED vars
  BY <1>12 DEF Inv, TypeOK, States, AtMostOneActive, QueueConsistency, ConfirmedBeforeWork, AtMostOneAgentPerOrder, vars
<1>13. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

THEOREM BackgroundMergeSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
