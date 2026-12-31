---- MODULE GitHubRestGate ----
\* models: host/src/review/github-client.ts, host/src/review/reviews.ts
\* words: Centralized GitHub REST budget, interactive reserve, circuit breaker, conditional ETag 304 cache, and terminal CI polling stop.
EXTENDS Naturals, TLAPS

\* words: Remaining core REST budget, breaker latch, ETag cache state, commit CI settlement state, coalesced in-flight slot, and action coverage flags.
VARIABLES remaining, blocked, cached, ciState, inFlight, history
\* words: All modeled state variables.
vars == <<remaining, blocked, cached, ciState, inFlight, history>>

\* words: Bounded core budget (4 total, 2 reserved for interactive opens/refreshes/merges).
MaxBudget == 4
\* words: Quota reserve below which background polling yields until window reset.
Reserve == 2
\* words: Budget value domain.
Budgets == 0..MaxBudget
\* words: Commit CI lifecycle domain.
CiStates == {"none", "pending", "settled"}
\* words: Coalesced in-flight request slot domain.
FlightStates == {"none", "background", "interactive"}
\* words: Coverage history tags so actions revisiting prior states still produce distinct states.
HistoryTags == {"hit304", "bgShed", "settledSkip", "windowReset"}

\* words: Every state variable stays inside its finite type domain.
TypeOK == /\ remaining \in Budgets
          /\ blocked \in BOOLEAN
          /\ cached \in BOOLEAN
          /\ ciState \in CiStates
          /\ inFlight \in FlightStates
          /\ history \subseteq HistoryTags

\* words: Start with full quota, breaker open, empty ETag cache, unsettled CI, and no request in flight.
Init == /\ remaining = MaxBudget
        /\ blocked = FALSE
        /\ cached = FALSE
        /\ ciState = "none"
        /\ inFlight = "none"
        /\ history = {}

\* code: host/src/review/github-client.ts:364
\* words: Admit a background REST read only when breaker is open, quota exceeds reserve, CI is not settled, and no request is in flight.
StartBg == /\ inFlight = "none"
           /\ ~blocked
           /\ remaining > Reserve
           /\ ciState # "settled"
           /\ inFlight' = "background"
           /\ UNCHANGED <<remaining, blocked, cached, ciState, history>>

\* code: host/src/review/github-client.ts:319
\* words: Shed a background poll without spending quota when breaker is tripped or remaining quota is at or below reserve.
ShedBg == /\ inFlight = "none"
          /\ (blocked \/ remaining <= Reserve)
          /\ "bgShed" \notin history
          /\ history' = history \cup {"bgShed"}
          /\ UNCHANGED <<remaining, blocked, cached, ciState, inFlight>>

\* code: host/src/review/reviews.ts:1349
\* words: Skip background CI polling without spending quota once the commit's CI reached a terminal settled state.
SkipSettledCi == /\ inFlight = "none"
                 /\ ciState = "settled"
                 /\ "settledSkip" \notin history
                 /\ history' = history \cup {"settledSkip"}
                 /\ UNCHANGED <<remaining, blocked, cached, ciState, inFlight>>

\* code: host/src/review/github-client.ts:364
\* words: Admit an interactive request whenever breaker is open and quota remains (interactive may use reserve down to 1).
StartInteractive == /\ inFlight = "none"
                    /\ ~blocked
                    /\ remaining > 0
                    /\ inFlight' = "interactive"
                    /\ UNCHANGED <<remaining, blocked, cached, ciState, history>>

\* code: host/src/review/github-client.ts:401
\* words: A 200 response consumes one unit of quota, caches an ETag, updates CI toward pending or settled, and latches the breaker if quota hits zero.
Respond200(nextCi) == /\ inFlight # "none"
                      /\ remaining > 0
                      /\ nextCi \in {"pending", "settled"}
                      /\ (ciState = "settled" => nextCi = "settled")
                      /\ remaining' = remaining - 1
                      /\ blocked' = (remaining - 1 = 0)
                      /\ cached' = TRUE
                      /\ ciState' = nextCi
                      /\ inFlight' = "none"
                      /\ UNCHANGED history

\* code: host/src/review/github-client.ts:386
\* words: A conditional 304 Not Modified hit returns cached data while preserving remaining quota unchanged.
Respond304 == /\ inFlight # "none"
              /\ cached
              /\ inFlight' = "none"
              /\ history' = history \cup {"hit304"}
              /\ UNCHANGED <<remaining, blocked, cached, ciState>>

\* code: host/src/review/github-client.ts:393
\* words: A 403 or 429 rate-limit response zeros remaining quota and latches the circuit breaker until window reset.
Respond403 == /\ inFlight # "none"
              /\ remaining' = 0
              /\ blocked' = TRUE
              /\ inFlight' = "none"
              /\ UNCHANGED <<cached, ciState, history>>

\* code: host/src/review/github-client.ts:189
\* words: Rate-limit window expiry restores full quota and clears the circuit breaker.
WindowReset == /\ inFlight = "none"
               /\ (blocked \/ remaining < MaxBudget)
               /\ remaining' = MaxBudget
               /\ blocked' = FALSE
               /\ history' = history \cup {"windowReset"}
               /\ UNCHANGED <<cached, ciState, inFlight>>

\* code: host/src/review/reviews.ts:1344
\* words: A new commit SHA resets CI settlement and ETag cache for the commit's checks.
NewCommit == /\ inFlight = "none"
             /\ (ciState # "none" \/ cached)
             /\ ciState' = "none"
             /\ cached' = FALSE
             /\ UNCHANGED <<remaining, blocked, inFlight, history>>

\* words: Next-state relation across all REST gate transitions.
Next == \/ StartBg
        \/ ShedBg
        \/ SkipSettledCi
        \/ StartInteractive
        \/ \E c \in {"pending", "settled"} : Respond200(c)
        \/ Respond304
        \/ Respond403
        \/ WindowReset
        \/ NewCommit

\* words: Complete safety specification.
Spec == Init /\ [][Next]_vars

\* words: Zero remaining quota always has the circuit breaker latched, and an open breaker always has quota left.
ZeroQuotaBlocked == (remaining = 0) <=> blocked

\* words: Background requests never run when blocked, at or below the interactive reserve, or on settled CI.
BackgroundRespectsReserve == (inFlight = "background") => (~blocked /\ remaining > Reserve /\ ciState # "settled")

\* words: Interactive requests never run while the circuit breaker is latched or quota is exhausted.
InteractiveRespectsBreaker == (inFlight = "interactive") => (~blocked /\ remaining > 0)

\* words: Combined inductive safety invariant.
Inv == TypeOK /\ ZeroQuotaBlocked /\ BackgroundRespectsReserve /\ InteractiveRespectsBreaker

\* words: Conditional 304 responses never consume quota, and blocked states never admit any new request.
ActionSafety == [][/\ ((inFlight # "none" /\ cached /\ inFlight' = "none" /\ "hit304" \in history' /\ "hit304" \notin history) => remaining' = remaining)
                   /\ (blocked => (inFlight = "none" => inFlight' = "none"))]_vars

LEMMA InitInv == Init => Inv
  BY DEF Init, Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
         MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags

LEMMA StepInv == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE StartBg
  BY <1>1 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              StartBg, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>2. CASE ShedBg
  BY <1>2 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              ShedBg, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>3. CASE SkipSettledCi
  BY <1>3 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              SkipSettledCi, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>4. CASE StartInteractive
  BY <1>4 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              StartInteractive, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>5. CASE \E c \in {"pending", "settled"} : Respond200(c)
  BY <1>5 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              Respond200, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>6. CASE Respond304
  BY <1>6 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              Respond304, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>7. CASE Respond403
  BY <1>7 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              Respond403, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>8. CASE WindowReset
  BY <1>8 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              WindowReset, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>9. CASE NewCommit
  BY <1>9 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
              NewCommit, MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker, vars
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM SpecInv == Spec => []Inv
  BY InitInv, StepInv, PTL DEF Spec

THEOREM SpecActionSafety == Spec => ActionSafety
<1>1. Inv /\ [Next]_vars => /\ ((inFlight # "none" /\ cached /\ inFlight' = "none" /\ "hit304" \in history' /\ "hit304" \notin history) => remaining' = remaining)
                            /\ (blocked => (inFlight = "none" => inFlight' = "none"))
  BY DEF Inv, TypeOK, ZeroQuotaBlocked, BackgroundRespectsReserve, InteractiveRespectsBreaker,
         Next, StartBg, ShedBg, SkipSettledCi, StartInteractive, Respond200, Respond304, Respond403, WindowReset, NewCommit, vars,
         MaxBudget, Reserve, Budgets, CiStates, FlightStates, HistoryTags
<1>2. QED
  BY SpecInv, <1>1, PTL DEF Spec, ActionSafety
====
