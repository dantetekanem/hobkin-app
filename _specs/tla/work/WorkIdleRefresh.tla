---- MODULE WorkIdleRefresh ----
\* models: packages/hobkin/src/cli/work/idle-refresh.mjs, packages/hobkin/src/cli/application.mjs
\* words: Only the idle Work dashboard can skip a read. A change wakes it; one bounded deadline catches missed events.
EXTENDS Naturals, TLAPS
VARIABLES watched, span, age, effect
vars == <<watched, span, age, effect>>

\* watched means both handles are live. A partial watch uses the fallback. A zero span means no saved hint.
\* Age is whole seconds since the read, saturated at its deadline. The offer time itself is modeled by WorkOfferTick.
\* effect records the most recent transition, including closure. Ignored, missed or obsolete events stutter.
Init == /\ watched = FALSE /\ span = 0 /\ age = 0 /\ effect = "start"
Open == effect # "closed"
Empty == /\ span' = 0 /\ age' = 0

\* words: Time can pass without a tick, including through the entire remaining interval.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:51
Time == /\ Open /\ age < span /\ age' = age + 1 /\ effect' = "time"
        /\ UNCHANGED <<watched, span>>

\* words: A relevant event clears the hint. A different input key or an earlier clock clears it at the start of the next read.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:28
Invalidate == /\ Open /\ Empty /\ effect' = "dirty" /\ UNCHANGED watched

\* words: Losing either watch, including a replaced folder, drops the old deadline before retrying.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:42
Lost == /\ Open /\ Empty /\ watched' = FALSE /\ effect' = "lost"

\* words: A waiting tick only returns the time hint. It never rolls a new deadline.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:51
Reuse == /\ Open /\ age < span /\ effect' = "reuse" /\ UNCHANGED <<watched, span, age>>

\* words: A successful idle read picks one delay from the range for the watches it has after trying both.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:59
Scan == /\ Open /\ age = span /\ watched' \in BOOLEAN /\ (watched => watched')
        /\ span' \in (IF watched' THEN 15..45 ELSE 5..10) /\ age' = 0 /\ effect' = "scan"

\* words: A thrown read leaves no deadline even if a missing watch was just restored.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:55
Fail == /\ Open /\ age = span /\ watched' \in BOOLEAN /\ (watched => watched')
        /\ Empty /\ effect' = "fail"

\* words: Enabled Work, jobs finishing and a director handoff read immediately without retaining anything.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:53
Active == /\ Open /\ Empty /\ effect' = "active" /\ UNCHANGED watched

\* words: Teardown is idempotent. No later tick or callback can rearm the watches.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:64
Close == /\ Empty /\ effect' = "closed" /\ watched' = FALSE

Next == Time \/ Invalidate \/ Lost \/ Reuse \/ Scan \/ Fail \/ Active \/ Close
Spec == Init /\ [][Next]_vars
TypeOK == /\ watched \in BOOLEAN /\ span \in Nat /\ age \in 0..span
          /\ effect \in {"start", "time", "dirty", "lost", "reuse", "scan", "fail", "active", "closed"}
\* words: Missed events can delay a read only up to the sampled deadline, shorter without both watches.
Bounded == span = 0 \/ (IF watched THEN span \in 15..45 ELSE span \in 5..10)
\* words: Only a fresh interval may suppress a read. No active, failed or invalidated read leaves a reusable hint.
Fresh == /\ (effect = "reuse" => age < span)
         /\ (effect = "scan" => age = 0 /\ span > 0)
         /\ (effect \in {"start", "dirty", "lost", "active", "fail", "closed"} => span = 0)
         /\ (effect \in {"closed", "lost"} => ~watched)
Inv == TypeOK /\ Bounded /\ Fresh
Discipline == /\ (effect' = "reuse" => age < span /\ UNCHANGED <<span, age, watched>>)
              /\ (effect' \in {"scan", "fail"} => age = span)
              /\ (effect' # "scan" => span' = 0 \/ span' = span)
              /\ (~Open => ~Open')
NoPostponement == [][Discipline]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Bounded, Fresh
LEMMA Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Time
  BY <1>1, SMT DEF Time, Open, Inv, TypeOK, Bounded, Fresh
<1>2. CASE Invalidate \/ Lost \/ Fail \/ Active \/ Close
  BY <1>2, SMT DEF Invalidate, Lost, Fail, Active, Close, Empty, Open, Inv, TypeOK, Bounded, Fresh
<1>3. CASE Reuse
  BY <1>3, SMT DEF Reuse, Open, Inv, TypeOK, Bounded, Fresh
<1>4. CASE Scan
  BY <1>4, SMT DEF Scan, Open, Inv, TypeOK, Bounded, Fresh
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF vars, Inv, TypeOK, Bounded, Fresh
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next
THEOREM AlwaysSafe == Spec => []Inv
  BY Initial, Preserve, PTL DEF Spec
THEOREM FixedDeadline == Spec => NoPostponement
<1>1. [Next]_vars => [Discipline]_vars
  BY SMT DEF Next, Time, Invalidate, Lost, Reuse, Scan, Fail, Active, Close, Empty, Open, Discipline, vars
<1>2. QED
  BY <1>1, PTL DEF Spec, NoPostponement
====
