---- MODULE LiveSummary ----
\* models: integrations/conference-room/live-summary.ts
\* models: integrations/conference-room/coordinator.ts
\* words: Coalescing single-flight Fast-tier live summarizer: at most one pass runs per room, log heartbeats never amplify calls, failed snapshots never spin, and deletion or shutdown blocks all late writes.
EXTENDS Naturals, TLAPS

MaxRev == 3

VARIABLES contentRev, logTicks, state, inFlight, runRev, pendingRev,
          dirty, savedRev, attemptedRev, deleted, closed, latePending, everDiscarded, bad
vars == <<contentRev, logTicks, state, inFlight, runRev, pendingRev,
          dirty, savedRev, attemptedRev, deleted, closed, latePending, everDiscarded, bad>>

Init == /\ contentRev = 0 /\ logTicks = 0 /\ state = "idle" /\ inFlight = 0
        /\ runRev = 0 /\ pendingRev = 0 /\ dirty = FALSE /\ savedRev = 0
        /\ attemptedRev = 0 /\ deleted = FALSE /\ closed = FALSE
        /\ latePending = FALSE /\ everDiscarded = FALSE /\ bad = FALSE

\* New conversational content arrives; bursts coalesce into scheduled or mark running dirty without launching a second call.
\* code: integrations/conference-room/live-summary.ts:207
NotifyContent ==
  /\ ~closed /\ ~deleted /\ contentRev < MaxRev
  /\ LET nextRev == contentRev + 1 IN
     /\ contentRev' = nextRev
     /\ IF state = "idle" THEN
          /\ state' = "scheduled" /\ pendingRev' = nextRev /\ dirty' = FALSE
        ELSE IF state = "scheduled" THEN
          /\ state' = "scheduled" /\ pendingRev' = nextRev /\ dirty' = FALSE
        ELSE
          /\ state' = "running" /\ pendingRev' = nextRev /\ dirty' = TRUE
  /\ UNCHANGED <<logTicks, inFlight, runRev, savedRev, attemptedRev, deleted, closed, latePending, everDiscarded, bad>>

\* Working-status log entries leave summaryContentKey unchanged and never schedule or start a model call.
\* code: integrations/conference-room/live-summary.ts:219
NotifyLog ==
  /\ ~closed /\ ~deleted /\ logTicks < 2
  /\ logTicks' = logTicks + 1
  /\ UNCHANGED <<contentRev, state, inFlight, runRev, pendingRev, dirty,
                 savedRev, attemptedRev, deleted, closed, latePending, everDiscarded, bad>>

\* Debounce timer fires and starts one single-flight Fast-tier pass for the latest pending snapshot.
\* code: integrations/conference-room/live-summary.ts:276
StartRun ==
  /\ ~closed /\ ~deleted /\ state = "scheduled"
  /\ pendingRev > savedRev /\ pendingRev # attemptedRev
  /\ state' = "running"
  /\ inFlight' = inFlight + 1
  /\ runRev' = pendingRev
  /\ pendingRev' = 0
  /\ dirty' = FALSE
  /\ bad' = (bad \/ inFlight > 0 \/ closed \/ deleted)
  /\ UNCHANGED <<contentRev, logTicks, savedRev, attemptedRev, deleted, closed, latePending, everDiscarded>>

\* A successful pass persists the monotonic revision and schedules at most one follow-up if newer content arrived.
\* code: integrations/conference-room/live-summary.ts:315
CompleteSuccess ==
  /\ ~closed /\ ~deleted /\ state = "running" /\ inFlight = 1
  /\ savedRev' = IF runRev > savedRev THEN runRev ELSE savedRev
  /\ attemptedRev' = 0
  /\ inFlight' = 0
  /\ runRev' = 0
  /\ dirty' = FALSE
  /\ IF dirty /\ pendingRev > runRev THEN
       /\ state' = "scheduled" /\ pendingRev' = pendingRev
     ELSE
       /\ state' = "idle" /\ pendingRev' = 0
  /\ bad' = (bad \/ closed \/ deleted)
  /\ UNCHANGED <<contentRev, logTicks, deleted, closed, latePending, everDiscarded>>

\* A failed or null pass records attemptedRev so the same snapshot never spins in a retry loop.
\* code: integrations/conference-room/live-summary.ts:340
CompleteFail ==
  /\ ~closed /\ ~deleted /\ state = "running" /\ inFlight = 1
  /\ attemptedRev' = runRev
  /\ inFlight' = 0
  /\ runRev' = 0
  /\ dirty' = FALSE
  /\ IF dirty /\ pendingRev > runRev THEN
       /\ state' = "scheduled" /\ pendingRev' = pendingRev
     ELSE
       /\ state' = "idle" /\ pendingRev' = 0
  /\ UNCHANGED <<contentRev, logTicks, savedRev, deleted, closed, latePending, everDiscarded, bad>>

\* Deleting a room aborts any in-flight pass and permanently removes its cached summary.
\* code: integrations/conference-room/live-summary.ts:415
Forget ==
  /\ ~closed /\ ~deleted
  /\ deleted' = TRUE
  /\ savedRev' = 0
  /\ attemptedRev' = 0
  /\ state' = "idle"
  /\ dirty' = FALSE
  /\ pendingRev' = 0
  /\ runRev' = 0
  /\ inFlight' = 0
  /\ latePending' = (latePending \/ inFlight = 1)
  /\ UNCHANGED <<contentRev, logTicks, closed, everDiscarded, bad>>

\* Closing the host aborts all in-flight passes and prevents any further scheduling or writes.
\* code: integrations/conference-room/live-summary.ts:429
Close ==
  /\ ~closed
  /\ closed' = TRUE
  /\ state' = "idle"
  /\ dirty' = FALSE
  /\ pendingRev' = 0
  /\ runRev' = 0
  /\ inFlight' = 0
  /\ latePending' = (latePending \/ inFlight = 1)
  /\ UNCHANGED <<contentRev, logTicks, savedRev, attemptedRev, deleted, everDiscarded, bad>>

\* An aborted pass resolving late after deletion or shutdown is discarded with zero state writes.
\* code: integrations/conference-room/live-summary.ts:307
DiscardLate ==
  /\ latePending /\ (closed \/ deleted)
  /\ latePending' = FALSE
  /\ everDiscarded' = TRUE
  /\ UNCHANGED <<contentRev, logTicks, state, inFlight, runRev, pendingRev,
                 dirty, savedRev, attemptedRev, deleted, closed, bad>>

Next == NotifyContent \/ NotifyLog \/ StartRun \/ CompleteSuccess
        \/ CompleteFail \/ Forget \/ Close \/ DiscardLate

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ contentRev \in 0..MaxRev
  /\ logTicks \in 0..2
  /\ state \in {"idle", "scheduled", "running"}
  /\ inFlight \in 0..1
  /\ runRev \in 0..MaxRev
  /\ pendingRev \in 0..MaxRev
  /\ dirty \in BOOLEAN
  /\ savedRev \in 0..MaxRev
  /\ attemptedRev \in 0..MaxRev
  /\ deleted \in BOOLEAN
  /\ closed \in BOOLEAN
  /\ latePending \in BOOLEAN
  /\ everDiscarded \in BOOLEAN
  /\ bad \in BOOLEAN

Safety ==
  /\ ~bad
  /\ inFlight = IF state = "running" THEN 1 ELSE 0
  /\ savedRev <= contentRev
  /\ runRev <= contentRev
  /\ pendingRev <= contentRev
  /\ attemptedRev <= contentRev
  /\ (state = "idle" => runRev = 0 /\ pendingRev = 0 /\ ~dirty)
  /\ (state = "scheduled" => ~closed /\ ~deleted /\ runRev = 0 /\ pendingRev > savedRev /\ pendingRev # attemptedRev /\ ~dirty)
  /\ (state = "running" => ~closed /\ ~deleted /\ runRev > savedRev /\ runRev # attemptedRev)
  /\ (dirty => state = "running" /\ pendingRev > runRev /\ pendingRev > attemptedRev)
  /\ (deleted => savedRev = 0 /\ attemptedRev = 0 /\ state = "idle" /\ inFlight = 0)
  /\ (closed => state = "idle" /\ inFlight = 0)

Inv == TypeOK /\ Safety

THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Safety, MaxRev
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ NotifyContent => Inv' BY SMT DEF Inv, TypeOK, Safety, NotifyContent, MaxRev
  <2>2. Inv /\ NotifyLog => Inv' BY SMT DEF Inv, TypeOK, Safety, NotifyLog, MaxRev
  <2>3. Inv /\ StartRun => Inv' BY SMT DEF Inv, TypeOK, Safety, StartRun, MaxRev
  <2>4. Inv /\ CompleteSuccess => Inv' BY SMT DEF Inv, TypeOK, Safety, CompleteSuccess, MaxRev
  <2>5. Inv /\ CompleteFail => Inv' BY SMT DEF Inv, TypeOK, Safety, CompleteFail, MaxRev
  <2>6. Inv /\ Forget => Inv' BY SMT DEF Inv, TypeOK, Safety, Forget, MaxRev
  <2>7. Inv /\ Close => Inv' BY SMT DEF Inv, TypeOK, Safety, Close, MaxRev
  <2>8. Inv /\ DiscardLate => Inv' BY SMT DEF Inv, TypeOK, Safety, DiscardLate, MaxRev
  <2>9. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Safety
  <2>10. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
