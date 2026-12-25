---- MODULE PlanUsageFreshness ----
\* models: packages/hobkin/src/cli/plan-usage.mjs, packages/hobkin/src/cli/work/usage.mjs, packages/hobkin/src/cli/work/usage-extension.mjs
\* words: Coalesced subscription usage refresh, per-provider stale/unavailable fallback, and monotonic OpenAI capture in subscription.json.
EXTENDS Naturals, TLAPS

CONSTANT MaxTime
ASSUME MaxTimeOK == MaxTime \in Nat /\ MaxTime >= 1

VARIABLES now, inFlight, refreshStart, activeCalls, subAt, planAt, planState, cacheAt, coalesced
vars == <<now, inFlight, refreshStart, activeCalls, subAt, planAt, planState, cacheAt, coalesced>>

TypeOK ==
  /\ now \in 0..MaxTime
  /\ inFlight \in {"idle", "refreshing"}
  /\ refreshStart \in 0..MaxTime
  /\ activeCalls \in 0..1
  /\ subAt \in 0..MaxTime
  /\ planAt \in 0..MaxTime
  /\ planState \in {"none", "fresh", "stale", "unavailable"}
  /\ cacheAt \in 0..MaxTime
  /\ coalesced \in BOOLEAN

\* words: Before any usage check or Pi reply, no refresh runs and no reading is cached.
Init ==
  /\ now = 0
  /\ inFlight = "idle"
  /\ refreshStart = 0
  /\ activeCalls = 0
  /\ subAt = 0
  /\ planAt = 0
  /\ planState = "none"
  /\ cacheAt = 0
  /\ coalesced = FALSE

\* words: Logical time advances up to MaxTime.
Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<inFlight, refreshStart, activeCalls, subAt, planAt, planState, cacheAt, coalesced>>

\* code: packages/hobkin/src/cli/plan-usage.mjs:405
\* words: When no refresh is running, readPlans starts one live refresh and stores it in inFlight.
StartRefresh ==
  /\ inFlight = "idle"
  /\ now > 0
  /\ inFlight' = "refreshing"
  /\ refreshStart' = now
  /\ activeCalls' = 1
  /\ UNCHANGED <<now, subAt, planAt, planState, cacheAt, coalesced>>

\* code: packages/hobkin/src/cli/plan-usage.mjs:397
\* words: A concurrent readPlans call joins the active refresh without starting a second provider probe.
CoalesceJoin ==
  /\ inFlight = "refreshing"
  /\ ~coalesced
  /\ coalesced' = TRUE
  /\ UNCHANGED <<now, inFlight, refreshStart, activeCalls, subAt, planAt, planState, cacheAt>>

\* code: packages/hobkin/src/cli/work/usage-extension.mjs:110
\* words: A live Pi session (job, durable hobkin, or main chat) records a newer OpenAI Codex reading monotonically.
PiCapture ==
  /\ now > 0
  /\ subAt < now
  /\ subAt' = now
  /\ UNCHANGED <<now, inFlight, refreshStart, activeCalls, planAt, planState, cacheAt, coalesced>>

\* code: packages/hobkin/src/cli/plan-usage.mjs:344
\* words: Live OpenAI refresh succeeds, persists subscription.json monotonically, and publishes a fresh plan reading.
CompleteSuccess ==
  /\ inFlight = "refreshing"
  /\ LET nextSub == IF subAt > refreshStart THEN subAt ELSE refreshStart
     IN /\ subAt' = nextSub
        /\ planAt' = nextSub
        /\ planState' = "fresh"
        /\ cacheAt' = refreshStart
        /\ inFlight' = "idle"
        /\ activeCalls' = 0
        /\ UNCHANGED <<now, refreshStart, coalesced>>

\* code: packages/hobkin/src/cli/plan-usage.mjs:353
\* words: Live OpenAI refresh fails while an open cached reading exists: keeps a newer in-flight Pi capture as fresh, otherwise marks the cached reading stale with its original source timestamp.
CompleteFailureCached ==
  /\ inFlight = "refreshing"
  /\ (subAt > 0 \/ planAt > 0)
  /\ IF subAt > refreshStart
     THEN /\ planAt' = subAt
          /\ planState' = "fresh"
     ELSE /\ planAt' = IF subAt >= planAt THEN subAt ELSE planAt
          /\ planState' = "stale"
  /\ cacheAt' = refreshStart
  /\ inFlight' = "idle"
  /\ activeCalls' = 0
  /\ UNCHANGED <<now, refreshStart, subAt, coalesced>>

\* code: packages/hobkin/src/cli/plan-usage.mjs:358
\* words: Live OpenAI refresh fails with no open cached windows left: marks OpenAI unavailable instead of assuming 100%.
CompleteFailureExpired ==
  /\ inFlight = "refreshing"
  /\ planState' = "unavailable"
  /\ cacheAt' = refreshStart
  /\ inFlight' = "idle"
  /\ activeCalls' = 0
  /\ UNCHANGED <<now, refreshStart, subAt, planAt, coalesced>>

Next ==
  \/ Tick
  \/ StartRefresh
  \/ CoalesceJoin
  \/ PiCapture
  \/ CompleteSuccess
  \/ CompleteFailureCached
  \/ CompleteFailureExpired

Spec == Init /\ [][Next]_vars

\* words: At most one live refresh runs per home at a time; concurrent callers coalesce onto it.
CoalescedSingleFlight ==
  /\ (inFlight = "refreshing" => activeCalls = 1)
  /\ (inFlight = "idle" => activeCalls = 0)

RefreshStartValid ==
  inFlight = "refreshing" => (refreshStart >= 1 /\ refreshStart <= now)

\* words: Persisted and cached source timestamps never exceed the current clock.
NoFutureTimestamps ==
  /\ subAt <= now
  /\ planAt <= now
  /\ cacheAt <= now

\* words: Fresh or stale OpenAI bars always come from an observed reading, never an invented 100%.
FreshOrStaleHasSource ==
  (planState \in {"fresh", "stale"}) => planAt > 0

\* words: A plan marked fresh never carries a source timestamp older than the refresh that wrote the cache.
FreshMatchesSource ==
  planState = "fresh" => (planAt > 0 /\ planAt >= cacheAt)

Inv ==
  /\ TypeOK
  /\ CoalescedSingleFlight
  /\ RefreshStartValid
  /\ NoFutureTimestamps
  /\ FreshOrStaleHasSource
  /\ FreshMatchesSource

\* words: subscription.json never moves backwards in source time.
SubMonotonicStep == subAt' >= subAt
SubscriptionMonotonic == [][SubMonotonicStep]_vars

LEMMA InitHolds == Init => Inv
  BY MaxTimeOK, SMT DEF Init, Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Tick
  BY <1>1, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, Tick
<1>2. CASE StartRefresh
  BY <1>2, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, StartRefresh
<1>3. CASE CoalesceJoin
  BY <1>3, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, CoalesceJoin
<1>4. CASE PiCapture
  BY <1>4, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, PiCapture
<1>5. CASE CompleteSuccess
  BY <1>5, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, CompleteSuccess
<1>6. CASE CompleteFailureCached
  BY <1>6, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, CompleteFailureCached
<1>7. CASE CompleteFailureExpired
  BY <1>7, MaxTimeOK, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, CompleteFailureExpired
<1>8. CASE UNCHANGED vars
  BY <1>8, SMT DEF Inv, TypeOK, CoalescedSingleFlight, RefreshStartValid, NoFutureTimestamps, FreshOrStaleHasSource, FreshMatchesSource, vars
<1>9. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

LEMMA StepSubMonotonic == Inv /\ [Next]_vars => [SubMonotonicStep]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE [SubMonotonicStep]_vars
  OBVIOUS
<1>1. CASE Tick
  BY <1>1, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, Tick
<1>2. CASE StartRefresh
  BY <1>2, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, StartRefresh
<1>3. CASE CoalesceJoin
  BY <1>3, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, CoalesceJoin
<1>4. CASE PiCapture
  BY <1>4, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, PiCapture
<1>5. CASE CompleteSuccess
  BY <1>5, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, CompleteSuccess
<1>6. CASE CompleteFailureCached
  BY <1>6, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, CompleteFailureCached
<1>7. CASE CompleteFailureExpired
  BY <1>7, MaxTimeOK, SMT DEF Inv, TypeOK, SubMonotonicStep, CompleteFailureExpired
<1>8. CASE UNCHANGED vars
  BY <1>8, SMT DEF SubMonotonicStep, vars
<1>9. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysSubMonotonic == Spec => SubscriptionMonotonic
  BY AlwaysInv, StepSubMonotonic, PTL DEF Spec, SubscriptionMonotonic
====
