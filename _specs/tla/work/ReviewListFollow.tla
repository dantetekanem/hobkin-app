---- MODULE ReviewListFollow ----
\* models: ui/src/features/work/review-list-follow.ts
\* words: Subscribers to one owner share a read and a clock. An invalidated flight settles before its replacement.
EXTENDS Naturals, TLAPS
CONSTANT MaxFollowers
ASSUME Capacity == MaxFollowers \in Nat /\ MaxFollowers > 0
VARIABLES readable, members, fast, running, flight, delay, effect
vars == <<readable, members, fast, running, flight, delay, effect>>

\* One owner (home and connection epoch); a new owner has its own instance. The React consumer tests check isolation.
\* readable combines visibility, host readiness, and the live owner's key. Delay is the armed timer's initial seconds,
\* not elapsed time (the callback is Fire). effect distinguishes transitions that otherwise revisit a state.
Available == readable /\ members > 0
Cadence(r, f) == IF r /\ f THEN {1} ELSE 10..15
Init == /\ readable = FALSE /\ members = 0 /\ fast = FALSE /\ running = FALSE
        /\ flight = "none" /\ delay = 0 /\ effect = "init"

\* code: ui/src/features/work/review-list-follow.ts:97
Reset == /\ delay' = 0
         /\ flight' = IF flight # "none" THEN "obsolete" ELSE IF Available' THEN "current" ELSE "none"

\* code: ui/src/features/work/review-list-follow.ts:102
Reconcile == IF Available # Available' THEN Reset
             ELSE IF delay > 0 /\ fast # fast'
                  THEN IF fast'
                       THEN /\ delay' = 0 /\ flight' = "current"
                       ELSE /\ delay' \in Cadence(running', fast') /\ UNCHANGED flight
                  ELSE UNCHANGED <<flight, delay>>

\* words: Attached consumers reuse the existing flight, unless availability opens a fresh read.
\* code: ui/src/features/work/review-list-follow.ts:120
Subscribe == /\ members < MaxFollowers /\ members' = members + 1
             /\ fast' \in BOOLEAN /\ (fast => fast') /\ effect' = "subscribe"
             /\ UNCHANGED <<readable, running>> /\ Reconcile

\* words: Leaving the final consumer cancels the timer and retires any answer still on the wire.
\* code: ui/src/features/work/review-list-follow.ts:137
Unsubscribe == /\ members > 0 /\ members' = members - 1
               /\ fast' \in BOOLEAN /\ (fast' => fast /\ members' > 0)
               /\ running' = (running /\ members' > 0) /\ effect' = "unsubscribe"
               /\ UNCHANGED readable /\ Reconcile

\* code: ui/src/features/work/review-list-follow.ts:131
Speed == /\ members > 0 /\ fast' = ~fast /\ effect' = "speed"
         /\ UNCHANGED <<readable, members, running>> /\ Reconcile

\* code: ui/src/features/work/review-list-follow.ts:102
Hide == /\ readable /\ readable' = FALSE /\ effect' = "hide"
        /\ UNCHANGED <<members, fast, running>> /\ Reconcile

\* code: ui/src/features/work/review-list-follow.ts:102
Show == /\ ~readable /\ readable' = TRUE /\ effect' = "show"
        /\ UNCHANGED <<members, fast, running>> /\ Reconcile

\* code: ui/src/features/work/review-list-follow.ts:117
Invalidate == /\ Available /\ UNCHANGED <<readable, members, fast, running>>
              /\ Reset /\ effect' = "invalidate"

\* code: ui/src/features/work/review-list-follow.ts:92
Fire == /\ Available /\ delay > 0 /\ flight = "none"
        /\ delay' = 0 /\ flight' = "current" /\ effect' = "fire"
        /\ UNCHANGED <<readable, members, fast, running>>

\* code: ui/src/features/work/review-list-follow.ts:70
Answer == /\ flight = "current" /\ Available
          /\ running' \in BOOLEAN /\ delay' \in Cadence(running', fast)
          /\ flight' = "none" /\ effect' = "answer"
          /\ UNCHANGED <<readable, members, fast>>

\* code: ui/src/features/work/review-list-follow.ts:76
Failed == /\ flight = "current" /\ Available
          /\ delay' \in Cadence(running, fast) /\ flight' = "none" /\ effect' = "failed"
          /\ UNCHANGED <<readable, members, fast, running>>

\* words: An obsolete answer never publishes. Settlement alone may start the one coalesced trailing read.
\* code: ui/src/features/work/review-list-follow.ts:80
Retire == /\ flight = "obsolete" /\ flight' = IF Available THEN "current" ELSE "none"
          /\ effect' = "retire" /\ UNCHANGED <<readable, members, fast, running, delay>>

Next == Subscribe \/ Unsubscribe \/ Speed \/ Hide \/ Show \/ Invalidate \/ Fire \/ Answer \/ Failed \/ Retire
Spec == Init /\ [][Next]_vars
TypeOK == /\ readable \in BOOLEAN /\ members \in 0..MaxFollowers /\ fast \in BOOLEAN /\ running \in BOOLEAN
          /\ flight \in {"none", "current", "obsolete"} /\ delay \in Nat
          /\ effect \in {"init", "subscribe", "unsubscribe", "speed", "hide", "show", "invalidate", "fire", "answer", "failed", "retire"}
\* words: Only a readable owner with followers can have a fresh flight or a timer, never both.
OneClock == /\ (delay > 0 => Available /\ flight = "none" /\ delay \in Cadence(running, fast))
            /\ (flight = "current" => Available)
            /\ (Available => delay > 0 \/ flight # "none")
            /\ (members = 0 => ~fast /\ ~running)
Inv == TypeOK /\ OneClock

\* words: A busy flight can only be replaced by a new one on settlement; no stale answer reaches the listeners.
Discipline == /\ (flight # "current" /\ flight' = "current" => Available' /\ (flight = "none" \/ effect' = "retire"))
              /\ (effect' \in {"answer", "failed"} => Available /\ flight = "current")
              /\ (flight = "obsolete" /\ effect' # "retire" => flight' = "obsolete")
              /\ (effect' = "retire" => flight' = (IF Available THEN "current" ELSE "none"))
SafeSteps == [][Discipline]_vars

LEMMA Initial == Init => Inv
  BY Capacity, SMT DEF Init, Inv, TypeOK, OneClock, Available, Cadence
LEMMA Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Subscribe
  BY <1>1, Capacity, SMT DEF Subscribe, Reconcile, Reset, Inv, TypeOK, OneClock, Available, Cadence
<1>7. CASE Unsubscribe
  BY <1>7, Capacity, SMT DEF Unsubscribe, Reconcile, Reset, Inv, TypeOK, OneClock, Available, Cadence
<1>8. CASE Speed
  BY <1>8, SMT DEF Speed, Reconcile, Reset, Inv, TypeOK, OneClock, Available, Cadence
<1>2. CASE Hide \/ Show \/ Invalidate
  BY <1>2, SMT DEF Hide, Show, Invalidate, Reconcile, Reset, Inv, TypeOK, OneClock, Available, Cadence
<1>3. CASE Fire \/ Answer \/ Failed \/ Retire
  BY <1>3, SMT DEF Fire, Answer, Failed, Retire, Inv, TypeOK, OneClock, Available, Cadence
<1>4. CASE UNCHANGED vars
  BY <1>4 DEF vars, Inv, TypeOK, OneClock, Available, Cadence
<1>5. QED
  BY <1>1, <1>7, <1>8, <1>2, <1>3, <1>4 DEF Next
THEOREM AlwaysSafe == Spec => []Inv
  BY Initial, Preserve, PTL DEF Spec
THEOREM SafeDelivery == Spec => SafeSteps
<1>1. Inv /\ [Next]_vars => [Discipline]_vars
  <2> SUFFICES ASSUME Inv, [Next]_vars PROVE [Discipline]_vars
    OBVIOUS
  <2>1. CASE Subscribe \/ Unsubscribe \/ Speed
    BY <2>1, SMT DEF Inv, OneClock, Discipline, Subscribe, Unsubscribe, Speed, Reconcile, Reset, Available, vars
  <2>2. CASE Hide \/ Show \/ Invalidate
    BY <2>2, SMT DEF Inv, OneClock, Discipline, Hide, Show, Invalidate, Reconcile, Reset, Available, vars
  <2>3. CASE Fire \/ Answer \/ Failed \/ Retire
    BY <2>3, SMT DEF Discipline, Fire, Answer, Failed, Retire, Available, vars
  <2>4. CASE UNCHANGED vars
    BY <2>4
  <2>5. QED
    BY <2>1, <2>2, <2>3, <2>4 DEF Next
<1>2. QED
  BY <1>1, AlwaysSafe, PTL DEF Spec, SafeSteps
====
