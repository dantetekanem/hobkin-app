---- MODULE AssessmentQueueOwner ----
\* models: host/src/review/assessment.ts, host/src/review/reviews.ts, host/src/review/seat.ts
\* words: Model assessment slots by commit key and base, omitting queue ordering, review computation, checkout locking, and callers after shutdown.
EXTENDS Naturals, FiniteSets, TLAPS

\* words: The check chooses a finite population and a worker limit.
CONSTANTS Keys, Capacity
\* words: Track pending and current bases, stop requests, shutdown, and coverage markers that never affect behavior.
VARIABLES queue, active, stopping, closed, history
\* words: The complete state, including coverage markers.
vars == <<queue, active, stopping, closed, history>>
\* words: Start with no work and an open assessment engine.
Init == /\ queue = [k \in Keys |-> 0]
        /\ active = [k \in Keys |-> 0]
        /\ stopping = {}
        /\ closed = FALSE
        /\ history = {}
\* words: A commit still owns its slot while its worker settles after a stop request.
Running == {k \in Keys : active[k] # 0}
\* words: Zero means no base, and the two nonzero values represent different bases.
TypeOK == /\ queue \in [Keys -> 0..2]
          /\ active \in [Keys -> 0..2]
          /\ stopping \subseteq Keys
          /\ closed \in BOOLEAN
          /\ history \subseteq {"queued", "replaced", "released", "unqueued", "stopped", "closed"}

\* code: host/src/review/assessment.ts:838
\* words: Queue a base or replace the waiting base when no worker owns this key.
Queue(k, b) == /\ ~closed /\ active[k] = 0 /\ b \in 1..2 /\ queue[k] # b
               /\ queue' = [j \in Keys |-> IF j = k THEN b ELSE queue[j]]
               /\ history' = history \cup {"queued"}
               /\ UNCHANGED <<active, stopping, closed>>
\* code: host/src/review/assessment.ts:826
\* words: A different base for a busy key replaces its pending work and requests the active worker to stop.
Replace(k, b) == /\ ~closed /\ active[k] # 0 /\ b \in 1..2 /\ active[k] # b /\ queue[k] # b
                 /\ queue' = [j \in Keys |-> IF j = k THEN b ELSE queue[j]]
                 /\ stopping' = stopping \cup {k}
                 /\ history' = history \cup {"replaced"}
                 /\ UNCHANGED <<active, closed>>
\* code: host/src/review/assessment.ts:847
\* words: Claim a waiting base only when its key is free and capacity remains.
Claim(k) == /\ ~closed /\ queue[k] # 0 /\ active[k] = 0 /\ Cardinality(Running) < Capacity
            /\ active' = [j \in Keys |-> IF j = k THEN queue[k] ELSE active[j]]
            /\ queue' = [j \in Keys |-> IF j = k THEN 0 ELSE queue[j]]
            /\ UNCHANGED <<closed, history, stopping>>
\* code: host/src/review/assessment.ts:871
\* words: Settling releases the key and forgets that worker's stop request.
Release(k) == /\ active[k] # 0
              /\ active' = [j \in Keys |-> IF j = k THEN 0 ELSE active[j]]
              /\ stopping' = stopping \ {k}
              /\ history' = history \cup {"released"}
              /\ UNCHANGED <<queue, closed>>
\* code: host/src/review/assessment.ts:888
\* words: Remove waiting work without releasing an active worker's slot.
Unqueue(k) == /\ queue[k] # 0
              /\ queue' = [j \in Keys |-> IF j = k THEN 0 ELSE queue[j]]
              /\ history' = history \cup {"unqueued"}
              /\ UNCHANGED <<active, stopping, closed>>
\* code: host/src/review/assessment.ts:923
\* words: Remove waiting work for an active key and request its worker to stop without freeing its slot.
Stop(k) == /\ active[k] # 0
           /\ stopping' = stopping \cup {k}
           /\ queue' = [j \in Keys |-> IF j = k THEN 0 ELSE queue[j]]
           /\ history' = history \cup {"stopped"}
           /\ UNCHANGED <<active, closed>>
\* code: host/src/review/assessment.ts:1378
\* words: Shutdown requests every active worker to stop and clears the queue without releasing slots.
Close == /\ ~closed /\ closed' = TRUE
         /\ stopping' = Running
         /\ queue' = [k \in Keys |-> 0]
         /\ history' = history \cup {"closed"}
         /\ UNCHANGED active

\* words: One event advances the queue; named disjuncts expose each action to coverage.
Next == \/ \E k \in Keys, b \in 1..2 : Queue(k, b)
        \/ \E k \in Keys, b \in 1..2 : Replace(k, b)
        \/ \E k \in Keys : Claim(k)
        \/ \E k \in Keys : Release(k)
        \/ \E k \in Keys : Unqueue(k)
        \/ \E k \in Keys : Stop(k)
        \/ Close
\* words: Start empty and allow only queue events and stuttering.
Spec == Init /\ [][Next]_vars
\* words: Active keys never exceed the worker limit.
WithinCapacity == Cardinality(Running) <= Capacity
\* words: A key with a stop request still has an active worker.
StoppedOwnersStillActive == stopping \subseteq Running
\* words: A replacement waiting on an active key implies the old worker has been asked to stop.
ReplacementWaits == \A k \in Keys : (active[k] # 0 /\ queue[k] # 0) => k \in stopping

\* words: The ownership rules used together as the inductive invariant.
Ownership == StoppedOwnersStillActive /\ ReplacementWaits
\* words: The model preserves ownership independently of the configured number of keys and slots.
THEOREM Spec => []Ownership
<1>1. Init => Ownership
  BY DEF Init, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
<1>2. Ownership /\ [Next]_vars => Ownership'
  <2>1. ASSUME Ownership, NEW k \in Keys, NEW b \in 1..2, Queue(k, b) PROVE Ownership'
    BY <2>1, SMT DEF Queue, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>2. ASSUME Ownership, NEW k \in Keys, NEW b \in 1..2, Replace(k, b) PROVE Ownership'
    BY <2>2, SMT DEF Replace, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>3. ASSUME Ownership, NEW k \in Keys, Claim(k) PROVE Ownership'
    BY <2>3, SMT DEF Claim, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>4. ASSUME Ownership, NEW k \in Keys, Release(k) PROVE Ownership'
    BY <2>4, SMT DEF Release, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>5. ASSUME Ownership, NEW k \in Keys, Unqueue(k) PROVE Ownership'
    BY <2>5, SMT DEF Unqueue, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>6. ASSUME Ownership, NEW k \in Keys, Stop(k) PROVE Ownership'
    BY <2>6, SMT DEF Stop, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>7. Close => Ownership'
    BY SMT DEF Close, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2>8. UNCHANGED vars => (Ownership => Ownership')
    BY DEF vars, Ownership, StoppedOwnersStillActive, ReplacementWaits, Running
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8 DEF Next
<1> QED BY PTL, <1>1, <1>2 DEF Spec
====
