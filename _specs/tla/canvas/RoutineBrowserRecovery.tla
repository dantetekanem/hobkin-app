---- MODULE RoutineBrowserRecovery ----
\* models: integrations/browser/host/routine.ts, integrations/browser/window/background-dispatcher.ts, src-tauri/src/browser/background.rs, src-tauri/src/browser/interact.js, packages/hobkin/src/cli/routine-browser.mjs
\* words: One isolated lookup shares three attempts across open and read. A claim consumes the only navigation or write; only the exact issued receipt can complete a step.
EXTENDS Naturals, TLAPS

\* One immutable grant/lease. Other grants have disjoint ids. Ticket numbers stand
\* for fresh UUIDs. flight is the window's outstanding claim, native call or
\* undelivered reply, including during a disconnect. An obsolete claim loses
\* eligibility before a new claim; subsequent duplicates stutter. Count a claim as a possible
\* execution even if it gets lost before reaching WebKit. "mixed" abstracts a
\* non-recoverable batch step; "write" includes close and explicit handoff.
\* A declined click consumes the possible write, ends its batch and gates the
\* lease. Model through the next independent read; close/handoff are Stop.
\* binding records the original click target, not page text. "issued" means the
\* number belongs to this lease's last successful control read on the same site.
\* "missing" includes controls withheld at read because their point was covered or unknown.
\* A claim is a possible write; sent tracks actual input, even if its reply is lost.
\* enabledAtRead is evidence for the original element in the last full unscoped read.
\* "exposed" also requires a positive hit at its visible center. It is not page text.
VARIABLES verb, phase, attempt, slept, ticket, flight, accepted, opens, writes, binding, sent, enabledAtRead
vars == <<verb, phase, attempt, slept, ticket, flight, accepted, opens, writes, binding, sent, enabledAtRead>>
Recoverable == verb \in {"open", "confirm", "read"}
Active == phase \in {"pending", "claimed"}
Terminal == phase \in {"done", "stopped", "exhausted"}

Init ==
  /\ verb \in {"open", "read", "mixed", "write"}
  /\ phase = "pending" /\ attempt = 1 /\ slept = 0
  /\ ticket = 1 /\ flight = 0 /\ accepted = 0
  /\ opens = 0 /\ writes = 0
  /\ binding \in (IF verb = "write" THEN {"other", "missing", "issued"} ELSE {"other"})
  /\ sent = FALSE
  /\ enabledAtRead \in (IF binding = "issued" THEN {"none", "enabled", "exposed"} ELSE {"none"})

TypeOK ==
  /\ verb \in {"open", "confirm", "read", "mixed", "write"}
  /\ phase \in {"pending", "claimed", "needsRead", "backoff", "done", "stopped", "exhausted"}
  /\ attempt \in 1..3 /\ ticket \in 1..4
  /\ flight \in 0..ticket /\ accepted \in 0..ticket
  /\ opens \in 0..1 /\ writes \in 0..1
  /\ binding \in {"other", "missing", "issued", "moved", "replaced", "foreign", "disabled", "covered", "unavailable"}
  /\ sent \in BOOLEAN /\ enabledAtRead \in {"none", "enabled", "exposed"}

Budget ==
  /\ (attempt = 1 => slept = 0)
  /\ (attempt = 2 => slept = 60)
  /\ (attempt = 3 => slept = 180)
  /\ (phase = "backoff" => Recoverable /\ attempt < 3)
  /\ (phase = "exhausted" => Recoverable /\ attempt = 3)
  /\ (~Recoverable => attempt = 1)
  /\ (verb = "read" => ticket \in {attempt, attempt + 1})
  /\ (verb # "read" => ticket = attempt)

NoReplay ==
  /\ (verb = "open" /\ phase \in {"pending", "backoff"} => opens = 0)
  /\ (verb = "open" /\ phase = "claimed" => opens = 1)
  /\ (verb = "confirm" => opens = 1)
  /\ (ticket > attempt => opens + writes = 1)
  /\ opens + writes <= 1
  /\ (verb = "write" => opens = 0)
  /\ (verb = "write" /\ phase = "pending" => writes = 0)
  /\ (verb = "write" /\ phase = "claimed" => writes = 1)
  /\ (writes = 1 => (verb = "write" /\ phase \in {"claimed", "needsRead", "done", "stopped"})
                     \/ (verb = "read" /\ ticket = attempt + 1))
  /\ (phase = "needsRead" => verb = "write" /\ writes = 1 /\ flight = 0)

Fresh ==
  /\ (phase = "claimed" => flight = ticket)
  /\ (phase = "done" => accepted = ticket)
  /\ (phase # "done" => accepted = 0)
  /\ (phase = "pending" => flight < ticket)

ClickSafety ==
  /\ (binding # "other" => verb = "write" \/ (verb = "read" /\ writes = 1))
  /\ (sent => binding = "issued" /\ verb = "write" /\ writes = 1
              /\ phase \in {"claimed", "done", "stopped"})
  /\ (verb = "write" /\ binding # "other" /\ phase = "done" => sent)
  /\ (phase = "needsRead" \/ (verb = "read" /\ writes = 1)
      => ~sent /\ (binding \in {"moved", "replaced"}
                    \/ (binding = "disabled" /\ enabledAtRead # "none")
                    \/ (binding = "covered" /\ enabledAtRead = "exposed")))

Inv == TypeOK /\ Budget /\ NoReplay /\ Fresh /\ ClickSafety

\* code: integrations/browser/host/routine.ts:111
\* words: A live grant and matching unclaimed id can start at most one operation on the lease.
Claim ==
  /\ phase = "pending" /\ flight = 0
  /\ phase' = "claimed" /\ flight' = ticket
  /\ opens' = IF verb = "open" THEN opens + 1 ELSE opens
  /\ writes' = IF verb = "write" THEN writes + 1 ELSE writes
  /\ UNCHANGED <<verb, attempt, slept, ticket, accepted, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:131
\* words: A missing claim, disconnect, lost reply or typed deadline invalidates the id. A possibly issued open becomes a read-only receipt check.
Timeout ==
  /\ Active /\ Recoverable /\ attempt < 3
  /\ phase' = "backoff"
  /\ verb' = IF verb = "open" /\ phase = "claimed" THEN "confirm" ELSE verb
  /\ UNCHANGED <<attempt, slept, ticket, flight, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:137
\* words: Only expiry of the full backoff while authorized advances the attempt and allocates a new id.
Retry ==
  /\ phase = "backoff"
  /\ phase' = "pending" /\ ticket' = ticket + 1 /\ attempt' = attempt + 1
  /\ slept' = slept + (IF attempt = 1 THEN 60 ELSE 120)
  /\ UNCHANGED <<verb, flight, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:122
\* words: The third timeout has no outgoing retry.
Exhaust ==
  /\ Active /\ Recoverable /\ attempt = 3
  /\ phase' = "exhausted"
  /\ UNCHANGED <<verb, attempt, slept, ticket, flight, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:189
\* words: Only a current successful open or exact native receipt on the same lease can start the requested read.
Advance ==
  /\ phase = "claimed" /\ flight = ticket /\ verb \in {"open", "confirm"}
  /\ phase' = "pending" /\ verb' = "read" /\ ticket' = ticket + 1 /\ flight' = 0
  /\ UNCHANGED <<attempt, slept, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: src-tauri/src/browser/interact.js:21
\* words: Navigation can race the claim or the native snapshot. A replaced document loses the read id even at the same URL.
PageChange ==
  /\ Active /\ verb = "write" /\ binding = "issued" /\ ~sent
  /\ binding' \in {"moved", "replaced", "foreign"}
  /\ UNCHANGED <<verb, phase, attempt, slept, ticket, flight, accepted, opens, writes, sent, enabledAtRead>>

\* code: src-tauri/src/browser/interact.js:814
\* words: A live control can become disabled without navigation. Hidden, inert or detached targets are unavailable, never a receipt.
ControlDisabled ==
  /\ Active /\ verb = "write" /\ binding = "issued" /\ ~sent
  /\ binding' \in {"disabled", "unavailable"}
  /\ UNCHANGED <<verb, phase, attempt, slept, ticket, flight, accepted, opens, writes, sent, enabledAtRead>>

\* code: src-tauri/src/browser/interact.js:856
\* words: Only a definite obstruction before scrolling is covered. Missing hits and failures after scrolling are unavailable.
PointBlocked ==
  /\ phase = "claimed" /\ verb = "write" /\ binding = "issued" /\ ~sent
  /\ binding' \in {"covered", "unavailable"}
  /\ UNCHANGED <<verb, phase, attempt, slept, ticket, flight, accepted, opens, writes, sent, enabledAtRead>>

\* code: src-tauri/src/browser/interact.js:1434
\* words: Only input on the original document with its issued number can run. A later error cannot become a no-click receipt.
SendClick ==
  /\ phase = "claimed" /\ verb = "write" /\ binding = "issued" /\ ~sent
  /\ sent' = TRUE
  /\ UNCHANGED <<verb, phase, attempt, slept, ticket, flight, accepted, opens, writes, binding, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:245
\* words: Only the current matching, pre-input click receipt can discard the batch and invalidate the old refs.
DeclineClick ==
  /\ phase = "claimed" /\ flight = ticket /\ verb = "write"
  /\ ~sent /\ (binding \in {"moved", "replaced"}
               \/ (binding = "disabled" /\ enabledAtRead # "none")
               \/ (binding = "covered" /\ enabledAtRead = "exposed"))
  /\ phase' = "needsRead" /\ flight' = 0
  /\ UNCHANGED <<verb, attempt, slept, ticket, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:173
\* words: The next command must be an independent full read, never more steps from the previous batch.
FreshRead ==
  /\ phase = "needsRead"
  /\ phase' = "pending" /\ verb' = "read" /\ ticket' = ticket + 1
  /\ UNCHANGED <<attempt, slept, flight, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:256
\* words: The current matching final reply is the only source of success.
Finish ==
  /\ phase = "claimed" /\ flight = ticket
  /\ (verb = "write" /\ binding # "other" => sent)
  /\ phase' = "done" /\ accepted' = flight /\ flight' = 0
  /\ UNCHANGED <<verb, attempt, slept, ticket, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:233
\* words: A stale claim or ordinary reply (also after reconnect) only releases the window. A native timeout releases it this way after Timeout.
Late ==
  /\ flight # 0 /\ (phase # "claimed" \/ flight # ticket)
  /\ flight' = 0
  /\ UNCHANGED <<verb, phase, attempt, slept, ticket, accepted, opens, writes, binding, sent, enabledAtRead>>

\* code: integrations/browser/host/routine.ts:85
\* words: Cancellation, revocation, block, handoff, failed confirmation, ambiguous write and mixed timeouts stop automation even in backoff or on a late stop.
Stop ==
  /\ ~Terminal
  /\ phase' = "stopped"
  /\ UNCHANGED <<verb, attempt, slept, ticket, flight, accepted, opens, writes, binding, sent, enabledAtRead>>

Next == Claim \/ Timeout \/ Retry \/ Exhaust \/ Advance \/ PageChange \/ ControlDisabled \/ PointBlocked \/ SendClick \/ DeclineClick \/ FreshRead \/ Finish \/ Late \/ Stop
Spec == Init /\ [][Next]_vars
NoRevival == [][Terminal => phase' = phase]_vars
StopsOnlyWhenFinished == (~ENABLED Next) => Terminal

THEOREM Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable

THEOREM Step == Inv /\ [Next]_vars => Inv' /\ (Terminal => phase' = phase)
<1>1. Inv /\ Claim => Inv' /\ ~Terminal
  BY SMT DEF Claim, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>2. Inv /\ Timeout => Inv' /\ ~Terminal
  BY SMT DEF Timeout, Active, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>3. Inv /\ Retry => Inv' /\ ~Terminal
  BY SMT DEF Retry, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>4. Inv /\ Exhaust => Inv' /\ ~Terminal
  BY SMT DEF Exhaust, Active, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>5. Inv /\ Advance => Inv' /\ ~Terminal
  BY SMT DEF Advance, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>6. Inv /\ Finish => Inv' /\ ~Terminal
  BY SMT DEF Finish, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>7. Inv /\ Late => Inv' /\ phase' = phase
  BY SMT DEF Late, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable
<1>8. Inv /\ Stop => Inv' /\ ~Terminal
  BY SMT DEF Stop, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>9. Inv /\ DeclineClick => Inv' /\ ~Terminal
  BY SMT DEF DeclineClick, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>10. Inv /\ FreshRead => Inv' /\ ~Terminal
  BY SMT DEF FreshRead, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>11. Inv /\ UNCHANGED vars => Inv' /\ phase' = phase
  BY DEF vars, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable
<1>12. Inv /\ PageChange => Inv' /\ ~Terminal
  BY SMT DEF PageChange, Active, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>13. Inv /\ SendClick => Inv' /\ ~Terminal
  BY SMT DEF SendClick, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>14. Inv /\ ControlDisabled => Inv' /\ ~Terminal
  BY SMT DEF ControlDisabled, Active, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1>15. Inv /\ PointBlocked => Inv' /\ ~Terminal
  BY SMT DEF PointBlocked, Inv, TypeOK, Budget, NoReplay, Fresh, ClickSafety, Recoverable, Terminal
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15 DEF Next

THEOREM Safety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
