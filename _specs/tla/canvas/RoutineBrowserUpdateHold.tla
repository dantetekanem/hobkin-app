---- MODULE RoutineBrowserUpdateHold ----
\* models: integrations/browser/window/background-dispatcher.ts, integrations/browser/window/BackgroundNavigation.tsx, ui/src/lib/window-updates.ts
\* words: An app-controlled window replacement must wait for every isolated browser lease, even between requests.
EXTENDS TLAPS

\* The last authoritative seats admitted by one dispatcher. A seat with no id
\* is still leased (idle, backing off or awaiting handoff). Claim/receipt and
\* terminal action rules are checked separately by RoutineBrowserRecovery.
\* Other window holds and drafts are one blocker. Pending represents either
\* kind of update; superseding it changes no guard. External kills are out of scope.
CONSTANT Leases
VARIABLES seats, withId, ready, disposed, held, other, pending, scheduled, applying
browser == <<seats, withId, ready, disposed, held>>
gate == <<other, pending, scheduled, applying>>
vars == <<browser, gate>>

Init == /\ seats = {} /\ withId = {} /\ ready = FALSE /\ disposed = FALSE /\ held = FALSE
        /\ other = FALSE /\ pending = FALSE /\ scheduled = FALSE /\ applying = FALSE

TypeOK == /\ seats \subseteq Leases /\ withId \subseteq seats
          /\ ready \in BOOLEAN /\ disposed \in BOOLEAN /\ held \in BOOLEAN
          /\ other \in BOOLEAN /\ pending \in BOOLEAN /\ scheduled \in BOOLEAN /\ applying \in BOOLEAN
Ownership == /\ held = (seats # {})
             /\ (disposed => ~held)
WindowSafe == applying => seats = {}
QueueSafe == /\ (scheduled => pending)
             /\ (applying => ~pending)
             /\ (pending /\ ~held /\ ~other => scheduled)
Inv == TypeOK /\ Ownership /\ WindowSafe /\ QueueSafe

\* code: integrations/browser/window/background-dispatcher.ts:295
\* words: A current nonempty snapshot takes one hold before dispatch. If replacement already began, the first hold throws and no claim is made.
Observe == /\ ~disposed /\ (held \/ ~applying)
           /\ seats' \in SUBSET Leases /\ seats' # {} /\ withId' \in SUBSET seats'
           /\ ready' = TRUE /\ held' = TRUE /\ UNCHANGED <<disposed, gate>>

\* code: integrations/browser/window/background-dispatcher.ts:290
\* words: Disconnected and pre-reset snapshots never retire leases.
Disconnect == /\ ready /\ ~disposed /\ ~applying
              /\ ready' = FALSE /\ UNCHANGED <<seats, withId, disposed, held, gate>>

\* code: integrations/browser/window/background-dispatcher.ts:310
\* words: A current empty snapshot retires the last lease. Release can schedule the pending update again.
Empty == /\ ~disposed /\ ~applying
         /\ seats' = {} /\ withId' = {} /\ ready' = TRUE /\ held' = FALSE
         /\ scheduled' = (scheduled \/ (pending /\ ~other))
         /\ UNCHANGED <<disposed, other, pending, applying>>

\* code: integrations/browser/window/background-dispatcher.ts:345
\* words: A disposed dispatcher no longer owns any leases or blocks the window.
Dispose == /\ ~disposed /\ ~applying
           /\ disposed' = TRUE /\ seats' = {} /\ withId' = {} /\ ready' = FALSE /\ held' = FALSE
           /\ scheduled' = (scheduled \/ (pending /\ ~other))
           /\ UNCHANGED <<other, pending, applying>>

\* code: ui/src/lib/window-updates.ts:30
Request == /\ ~applying /\ pending' = TRUE
           /\ scheduled' = (scheduled \/ (~held /\ ~other))
           /\ UNCHANGED <<browser, other, applying>>

\* code: ui/src/lib/window-updates.ts:24
OtherBlocker == /\ ~applying /\ other' = ~other
                /\ scheduled' = (scheduled \/ (pending /\ ~held /\ ~other'))
                /\ UNCHANGED <<browser, pending, applying>>

\* code: ui/src/lib/window-updates.ts:40
\* words: A queued microtask rechecks holds, including any acquired since it was scheduled.
Flush == /\ scheduled /\ scheduled' = FALSE
         /\ applying' = (~held /\ ~other) /\ pending' = (held \/ other)
         /\ UNCHANGED <<browser, other>>

Next == Observe \/ Disconnect \/ Empty \/ Dispose \/ Request \/ OtherBlocker \/ Flush
Spec == Init /\ [][Next]_vars
StopsOnlyWhenApplying == (~ENABLED Next) => applying

THEOREM Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Ownership, WindowSafe, QueueSafe

THEOREM Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE DEF Inv, TypeOK, Ownership, WindowSafe, QueueSafe, vars, browser, gate
<1>1. CASE Observe
  BY <1>1, SMT DEF Observe
<1>2. CASE Disconnect
  BY <1>2, SMT DEF Disconnect
<1>3. CASE Empty
  BY <1>3, SMT DEF Empty
<1>4. CASE Dispose
  BY <1>4, SMT DEF Dispose
<1>5. CASE Request
  BY <1>5, SMT DEF Request
<1>6. CASE OtherBlocker
  BY <1>6, SMT DEF OtherBlocker
<1>7. CASE Flush
  BY <1>7, SMT DEF Flush
<1>8. CASE UNCHANGED vars
  BY <1>8, SMT
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM Safety == Spec => []Inv
  BY Initial, Inductive, PTL DEF Spec
====
