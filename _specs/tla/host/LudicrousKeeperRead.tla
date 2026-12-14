---- MODULE LudicrousKeeperRead ----
\* models: host/src/ludicrous.ts, host/src/host.ts, host/src/owner.ts, packages/hobkin/src/cli/ludicrous/conductor.mjs
\* words: The keeper coalesces scheduled reads and notifies the host only when a successful read changes the cached view.
EXTENDS Naturals, TLAPS

\* This projection uses two serialized view classes and up to three notifications.
\* It omits elapsed time, direct command reads, producer identity and publishedFor.
\* History distinguishes outcomes for coverage; it does not drive any transition.
\* words: The source, cached view, pending read, shutdown state, notification count and coverage history.
VARIABLES conductor, view, held, timer, closed, changes, history
\* words: An unchanged tuple is a stuttering step.
vars == <<conductor, view, held, timer, closed, changes, history>>
\* words: The first read is scheduled before a conductor or cached view is available.
Init == /\ conductor = FALSE /\ view = 1 /\ held = 0 /\ timer = TRUE
        /\ closed = FALSE /\ changes = 0 /\ history = {}
\* words: The cache can be empty or hold either view, with at most three notifications in this check.
TypeOK == /\ conductor \in BOOLEAN /\ view \in 1..2 /\ held \in 0..2
          /\ timer \in BOOLEAN /\ closed \in BOOLEAN /\ changes \in 0..3
          /\ history \subseteq {"scheduled", "no-view", "failed", "same", "changed", "close"}

\* code: host/src/host.ts:624
\* code: host/src/owner.ts:445
\* words: The host's provider may begin or cease supplying a conductor.
ConductorChange == /\ conductor' = ~conductor /\ UNCHANGED <<view, held, timer, closed, changes, history>>
\* code: packages/hobkin/src/cli/ludicrous/conductor.mjs:928
\* words: The source view may change independently of the keeper's cache.
ViewChange == /\ view' = 3 - view /\ UNCHANGED <<conductor, held, timer, closed, changes, history>>
\* code: host/src/ludicrous.ts:53
\* words: Schedule a read only when open and not already scheduled.
Schedule == /\ ~closed /\ ~timer /\ timer' = TRUE /\ history' = history \cup {"scheduled"}
            /\ UNCHANGED <<conductor, view, held, closed, changes>>
\* code: host/src/ludicrous.ts:70
\* words: When a scheduled read finds no conductor, it keeps the previous view without notifying.
NoConductor == /\ ~closed /\ timer /\ ~conductor /\ timer' = FALSE /\ history' = history \cup {"no-view"}
               /\ UNCHANGED <<conductor, view, held, closed, changes>>
\* code: host/src/ludicrous.ts:75
\* words: When a scheduled read fails, it keeps the previous view without notifying.
ReadFailed == /\ ~closed /\ timer /\ conductor /\ timer' = FALSE /\ history' = history \cup {"failed"}
              /\ UNCHANGED <<conductor, view, held, closed, changes>>
\* code: host/src/ludicrous.ts:80
\* words: A successful scheduled read of the same serialized view does not notify the host.
Same == /\ ~closed /\ timer /\ conductor /\ held = view /\ timer' = FALSE /\ history' = history \cup {"same"}
        /\ UNCHANGED <<conductor, view, held, closed, changes>>
\* code: host/src/ludicrous.ts:82
\* words: A successful scheduled read of a changed view caches it before notifying the host.
Changed == /\ ~closed /\ timer /\ conductor /\ held # view /\ changes < 3
           /\ held' = view /\ changes' = changes + 1 /\ timer' = FALSE /\ history' = history \cup {"changed"}
           /\ UNCHANGED <<conductor, view, closed>>
\* code: host/src/ludicrous.ts:88
\* words: Shutdown cancels the effective pending read and prevents future notifications.
Close == /\ ~closed /\ closed' = TRUE /\ timer' = FALSE /\ history' = history \cup {"close"}
         /\ UNCHANGED <<conductor, view, held, changes>>
\* words: The source may change, a read may be scheduled or settle, or the keeper may shut down.
Next == ConductorChange \/ ViewChange \/ Schedule \/ NoConductor \/ ReadFailed \/ Same \/ Changed \/ Close
\* words: The keeper starts with an empty cache and then follows these transitions or stutters.
Spec == Init /\ [][Next]_vars

\* words: A step that notifies must change the cached view while the keeper is open and the conductor is available.
PublishingStep == changes' # changes => held' # held /\ conductor /\ ~closed
\* words: Every step obeys the notification rule.
OnlyChangedPublishes == [][PublishingStep]_vars
\* words: Before the first cached view, there have been no notifications.
NoPublishBeforeView == held = 0 => changes = 0
\* words: The inductive state invariant combines the bounds and the empty-cache rule.
Inv == TypeOK /\ NoPublishBeforeView

\* words: The initial state has the right types and no notifications.
LEMMA InitSafe == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, NoPublishBeforeView

\* words: Every next step preserves the invariant and obeys the notification rule.
LEMMA StepSafe == Inv /\ [Next]_vars => Inv' /\ [PublishingStep]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [PublishingStep]_vars
  OBVIOUS
<1>1. CASE ConductorChange \/ ViewChange
  BY <1>1, SMT DEF Inv, TypeOK, NoPublishBeforeView, ConductorChange, ViewChange, PublishingStep
<1>2. CASE Schedule \/ NoConductor \/ ReadFailed \/ Same \/ Close
  BY <1>2, SMT DEF Inv, TypeOK, NoPublishBeforeView, Schedule, NoConductor, ReadFailed, Same, Close, PublishingStep
<1>3. CASE Changed
  BY <1>3, SMT DEF Inv, TypeOK, NoPublishBeforeView, Changed, PublishingStep
<1>4. CASE UNCHANGED vars
  BY <1>4 DEF Inv, TypeOK, NoPublishBeforeView, PublishingStep, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next

\* words: Under the modeled transitions the state and notification rules always hold.
THEOREM KeeperReadSafety == Spec => []Inv /\ OnlyChangedPublishes
  BY InitSafe, StepSafe, PTL DEF Spec, OnlyChangedPublishes
====
