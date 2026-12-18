---- MODULE BackgroundJobs ----
\* models: packages/hobkin/src/cli/background-jobs.mjs, packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/hobkin-tell.mjs
\* words: Multiple producers share a bounded set of readers. A second signal is a follow-up, not another concurrent reader.
EXTENDS Naturals, TLAPS
VARIABLES clock, slots, due, owed, busy, closed, effect
vars == <<clock, slots, due, owed, busy, closed, effect>>

\* Two competing keys in registration order, one or two available slots. Other jobs reduce the available slots.
\* Time is reduced to three ordered instants, including ties. Zero means no deadline. owed marks an explicit
\* caller awaiting the queued read. Values and durable messages stay with their producers, not in this model.
\* effect distinguishes otherwise identical states for action coverage. Settling includes failure.
Keys == 1..2
Zero == [k \in Keys |-> 0]
None == [k \in Keys |-> FALSE]
Used == busy[1] + busy[2]
Init == /\ clock = 1 /\ slots \in 1..2 /\ due = Zero /\ owed = None /\ busy = Zero
        /\ closed = FALSE /\ effect = "idle"

\* words: A file notification or producer requests a read. Only a stronger request can move the deadline earlier.
\* code: packages/hobkin/src/cli/background-jobs.mjs:43
Signal(k) ==
  /\ ~closed /\ effect' = "signal"
  /\ \E at \in clock..3, direct \in BOOLEAN :
       /\ (direct => at = clock)
       /\ due' = [due EXCEPT ![k] = IF @ = 0 \/ at < @ THEN at ELSE @]
       /\ owed' = [owed EXCEPT ![k] = @ \/ direct]
  /\ UNCHANGED <<clock, slots, busy, closed>>

\* words: Time can pass while readers are busy. A late alarm must not change pending deadlines.
\* code: packages/hobkin/src/cli/background-jobs.mjs:76
Time == /\ ~closed /\ clock < 3 /\ clock' = clock + 1 /\ effect' = "time"
        /\ UNCHANGED <<slots, due, owed, busy, closed>>

Ready(k) == /\ busy[k] = 0 /\ due[k] > 0 /\ due[k] <= clock
First(k) == LET other == 3 - k IN
            ~Ready(other) \/ due[k] < due[other] \/ (due[k] = due[other] /\ k = 1)
Clear(k) == /\ due' = [due EXCEPT ![k] = 0] /\ owed' = [owed EXCEPT ![k] = FALSE]

\* words: Take the earliest runnable signal and reserve its key before invoking the reader, even if it re-enters.
\* code: packages/hobkin/src/cli/background-jobs.mjs:88
Start(k) == /\ ~closed /\ Used < slots /\ Ready(k) /\ First(k) /\ Clear(k)
            /\ busy' = [busy EXCEPT ![k] = @ + 1] /\ effect' = "start"
            /\ UNCHANGED <<clock, slots, closed>>

\* words: Resolve or reject this read only. A newer signal still waits for the next pass.
\* code: packages/hobkin/src/cli/background-jobs.mjs:95
Settle(k) == /\ busy[k] = 1 /\ busy' = [busy EXCEPT ![k] = 0] /\ effect' = "settle"
             /\ UNCHANGED <<clock, slots, due, owed, closed>>

\* words: A full dashboard can cover a queued activity update, never an explicit request.
\* code: packages/hobkin/src/cli/background-jobs.mjs:103
Cover(k) == /\ ~closed /\ due[k] > 0 /\ ~owed[k] /\ Clear(k) /\ effect' = "cover"
            /\ UNCHANGED <<clock, slots, busy, closed>>

\* words: Reject pending requests and stop admission. Existing readers can still drain.
\* code: packages/hobkin/src/cli/background-jobs.mjs:110
Close == /\ closed' = TRUE /\ due' = Zero /\ owed' = None /\ effect' = "close"
         /\ UNCHANGED <<clock, slots, busy>>
Next == Time \/ (\E k \in Keys : Signal(k)) \/ (\E k \in Keys : Start(k))
             \/ (\E k \in Keys : Settle(k)) \/ (\E k \in Keys : Cover(k)) \/ Close
Spec == Init /\ [][Next]_vars
TypeOK == /\ clock \in 1..3 /\ slots \in 1..2 /\ due \in [Keys -> 0..3]
          /\ owed \in [Keys -> BOOLEAN] /\ busy \in [Keys -> Nat] /\ closed \in BOOLEAN
          /\ effect \in {"idle", "time", "signal", "start", "settle", "cover", "close"}
\* words: Never exceed capacity or run the same reader twice. An explicit caller has a due read or has been taken.
Bounded == /\ Used <= slots /\ (closed => due = Zero /\ owed = None)
           /\ \A k \in Keys : busy[k] <= 1 /\ (owed[k] => due[k] > 0 /\ due[k] <= clock)
Inv == TypeOK /\ Bounded
\* words: New pushes cannot starve an earlier request. Finishing a reader cannot erase its follow-up.
Order == /\ (closed => closed')
         /\ \A k \in Keys :
              /\ (busy'[k] > busy[k] => ~closed /\ Ready(k) /\ First(k) /\ Used < slots)
              /\ (due[k] > 0 /\ due'[k] > 0 => due'[k] <= due[k])
              /\ (owed[k] /\ ~closed' /\ busy'[k] <= busy[k] => owed'[k])
              /\ (busy'[k] < busy[k] => due'[k] = due[k])
QueueOrder == [][Order]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Bounded, Keys, Zero, None, Used
LEMMA Preserve == Inv /\ [Next]_vars => Inv' /\ [Order]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [Order]_vars
  OBVIOUS
<1>1. CASE Time
  BY <1>1, SMT DEF Time, Inv, TypeOK, Bounded, Order, Keys, Used, Ready, First
<1>2. CASE \E k \in Keys : Signal(k)
  BY <1>2, SMT DEF Signal, Inv, TypeOK, Bounded, Order, Keys, Used, Ready, First
<1>3. CASE \E k \in Keys : Start(k)
  BY <1>3, SMT DEF Start, Clear, Inv, TypeOK, Bounded, Order, Keys, Used, Ready, First
<1>4. CASE \E k \in Keys : Settle(k)
  BY <1>4, SMT DEF Settle, Inv, TypeOK, Bounded, Order, Keys, Used, Ready, First
<1>5. CASE \E k \in Keys : Cover(k)
  BY <1>5, SMT DEF Cover, Clear, Inv, TypeOK, Bounded, Order, Keys, Used, Ready, First
<1>6. CASE Close
  BY <1>6, SMT DEF Close, Inv, TypeOK, Bounded, Order, Keys, Used, Ready, First, Zero, None
<1>7. CASE UNCHANGED vars
  BY <1>7 DEF vars, Inv, TypeOK, Bounded, Used
<1>8. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next
THEOREM AlwaysSafe == Spec => []Inv /\ QueueOrder
  BY Initial, Preserve, PTL DEF Spec, QueueOrder
====
