---- MODULE AgentRecentBrief ----
\* models: ui/src/features/hobkins/recent-brief.ts
\* words: Floating two-line catch-up brief lifecycle per durable hobkin across idle breaks, manual /recap, turn starts, closing by its button, typing or a click inside its own pane (or window when alone), home switches, and late async RPC responses.
EXTENDS Naturals, TLAPS

CONSTANTS Keys, None, LastHome, MaxToken

ASSUME ConstantsOK ==
  /\ None \notin Keys
  /\ LastHome \in Nat /\ LastHome >= 1
  /\ MaxToken \in Nat /\ MaxToken >= 1

Homes == 1..LastHome
Tokens == 0..MaxToken
LiveTokens == 1..MaxToken
Visibilities == {"hidden", "loading", "shown"}
Requests == (Homes \X LiveTokens) \X Keys

\* armed: a press that began after the open brief was up is waiting for its click.
VARIABLES home, settled, working, idle, vis, activeKey, hasText, token, dismissedKey, manual, inFlight, armed
vars == <<home, settled, working, idle, vis, activeKey, hasText, token, dismissedKey, manual, inFlight, armed>>

TypeOK ==
  /\ home \in Homes
  /\ settled \in Keys \cup {None}
  /\ working \in BOOLEAN
  /\ idle \in BOOLEAN
  /\ vis \in Visibilities
  /\ activeKey \in Keys \cup {None}
  /\ hasText \in BOOLEAN
  /\ token \in Tokens
  /\ dismissedKey \in Keys \cup {None}
  /\ manual \in BOOLEAN
  /\ inFlight \subseteq Requests
  /\ armed \in BOOLEAN

ShapeInv ==
  /\ (vis = "hidden" => activeKey = None /\ ~hasText /\ ~manual)
  /\ (vis = "loading" => activeKey \in Keys /\ ~hasText /\ token > 0)
  /\ (vis = "shown" => activeKey \in Keys /\ hasText /\ token > 0)

NoBriefWithoutSettled == settled = None => vis = "hidden"

AutoNeverWhileWorking == (working /\ ~manual) => vis = "hidden"

InFlightTokenBound ==
  \A req \in inFlight :
    /\ req[1][1] <= home
    /\ (req[1][1] = home => req[1][2] <= token)

\* words: Only an open brief waits for a click.
ArmedOnlyWhileOpen == armed => vis # "hidden"

Inv == TypeOK /\ ShapeInv /\ NoBriefWithoutSettled /\ AutoNeverWhileWorking /\ InFlightTokenBound /\ ArmedOnlyWhileOpen

Init ==
  /\ home = 1
  /\ settled = None
  /\ working = FALSE
  /\ idle = FALSE
  /\ vis = "hidden"
  /\ activeKey = None
  /\ hasText = FALSE
  /\ token = 0
  /\ dismissedKey = None
  /\ manual = FALSE
  /\ inFlight = {}
  /\ armed = FALSE

\* code: ui/src/features/hobkins/recent-brief.ts:394
TurnSettled(k) ==
  /\ k \in Keys
  /\ settled' = k
  /\ working' = FALSE
  /\ UNCHANGED <<home, idle, vis, activeKey, hasText, token, dismissedKey, manual, inFlight, armed>>

\* code: ui/src/features/hobkins/recent-brief.ts:203
TurnStarted ==
  /\ token < MaxToken
  /\ working' = TRUE
  /\ vis' = "hidden"
  /\ activeKey' = None
  /\ hasText' = FALSE
  /\ token' = token + 1
  /\ dismissedKey' = None
  /\ manual' = FALSE
  /\ idle' = FALSE
  /\ armed' = FALSE
  /\ UNCHANGED <<home, settled, inFlight>>

\* code: ui/src/features/hobkins/recent-brief.ts:65
BecomeIdle ==
  /\ ~idle
  /\ idle' = TRUE
  /\ UNCHANGED <<home, settled, working, vis, activeKey, hasText, token, dismissedKey, manual, inFlight, armed>>

\* code: ui/src/features/hobkins/recent-brief.ts:81
VisitOrReturn ==
  IF settled = None THEN
    /\ vis' = "hidden"
    /\ activeKey' = None
    /\ hasText' = FALSE
    /\ manual' = FALSE
    /\ dismissedKey' = IF idle THEN None ELSE dismissedKey
    /\ idle' = FALSE
    /\ armed' = FALSE
    /\ UNCHANGED <<home, settled, working, token, inFlight>>
  ELSE IF working THEN
    /\ dismissedKey' = IF idle THEN None ELSE dismissedKey
    /\ idle' = FALSE
    /\ UNCHANGED <<home, settled, working, vis, activeKey, hasText, token, manual, inFlight, armed>>
  ELSE IF ~idle THEN
    IF activeKey # None /\ activeKey # settled THEN
      /\ token < MaxToken
      /\ vis' = "hidden"
      /\ activeKey' = None
      /\ hasText' = FALSE
      /\ token' = token + 1
      /\ manual' = FALSE
      /\ idle' = FALSE
      /\ armed' = FALSE
      /\ UNCHANGED <<home, settled, working, dismissedKey, inFlight>>
    ELSE
      /\ idle' = FALSE
      /\ UNCHANGED <<home, settled, working, vis, activeKey, hasText, token, dismissedKey, manual, inFlight, armed>>
  ELSE IF (vis = "loading" \/ vis = "shown") /\ activeKey = settled THEN
    /\ dismissedKey' = None
    /\ idle' = FALSE
    /\ UNCHANGED <<home, settled, working, vis, activeKey, hasText, token, manual, inFlight, armed>>
  ELSE
    /\ token < MaxToken
    /\ vis' = "loading"
    /\ activeKey' = settled
    /\ hasText' = FALSE
    /\ token' = token + 1
    /\ dismissedKey' = None
    /\ manual' = FALSE
    /\ idle' = FALSE
    /\ inFlight' = inFlight \cup {<<<<home, token + 1>>, settled>>}
    /\ armed' = FALSE
    /\ UNCHANGED <<home, settled, working>>

\* code: ui/src/features/hobkins/recent-brief.ts:148
ManualRecap ==
  /\ settled \in Keys
  /\ token < MaxToken
  /\ vis' = "loading"
  /\ activeKey' = settled
  /\ hasText' = FALSE
  /\ token' = token + 1
  /\ dismissedKey' = None
  /\ manual' = TRUE
  /\ idle' = FALSE
  /\ inFlight' = inFlight \cup {<<<<home, token + 1>>, settled>>}
  /\ armed' = FALSE
  /\ UNCHANGED <<home, settled, working>>

MatchesCurrent(req) ==
  /\ req[1][1] = home
  /\ vis = "loading"
  /\ req[1][2] = token
  /\ req[2] = activeKey

\* code: ui/src/features/hobkins/recent-brief.ts:181
ResolveOk(req) ==
  /\ req \in inFlight
  /\ inFlight' = inFlight \ {req}
  /\ IF MatchesCurrent(req) THEN
       /\ vis' = "shown"
       /\ hasText' = TRUE
     ELSE
       UNCHANGED <<vis, hasText>>
  /\ UNCHANGED <<home, settled, working, idle, activeKey, token, dismissedKey, manual, armed>>

\* code: ui/src/features/hobkins/recent-brief.ts:178
ResolveNull(req) ==
  /\ req \in inFlight
  /\ inFlight' = inFlight \ {req}
  /\ IF MatchesCurrent(req) THEN
       /\ vis' = "hidden"
       /\ activeKey' = None
       /\ hasText' = FALSE
       /\ manual' = FALSE
       /\ armed' = FALSE
     ELSE
       UNCHANGED <<vis, activeKey, hasText, manual, armed>>
  /\ UNCHANGED <<home, settled, working, idle, token, dismissedKey>>

\* code: ui/src/features/hobkins/recent-brief.ts:188
Dismiss ==
  /\ vis # "hidden"
  /\ token < MaxToken
  /\ vis' = "hidden"
  /\ activeKey' = None
  /\ hasText' = FALSE
  /\ token' = token + 1
  /\ dismissedKey' = activeKey
  /\ manual' = FALSE
  /\ idle' = FALSE
  /\ armed' = FALSE
  /\ UNCHANGED <<home, settled, working, inFlight>>

\* words: A press in this brief's click target while open arms its click, unless it is the press that brought the user back.
\* code: ui/src/features/hobkins/recent-brief.ts:242
Press ==
  /\ armed' \in (IF vis = "hidden" THEN {FALSE} ELSE BOOLEAN)
  /\ UNCHANGED <<home, settled, working, idle, vis, activeKey, hasText, token, dismissedKey, manual, inFlight>>

\* words: A click in this brief's click target closes the brief only when its press was armed.
\* code: ui/src/features/hobkins/recent-brief.ts:245
Click ==
  IF armed THEN Dismiss ELSE UNCHANGED vars

\* code: ui/src/features/hobkins/recent-brief.ts:325
SwitchHome ==
  /\ home < LastHome
  /\ home' = home + 1
  /\ settled' = None
  /\ working' = FALSE
  /\ idle' = FALSE
  /\ vis' = "hidden"
  /\ activeKey' = None
  /\ hasText' = FALSE
  /\ token' = 0
  /\ dismissedKey' = None
  /\ manual' = FALSE
  /\ armed' = FALSE
  /\ UNCHANGED <<inFlight>>

Next ==
  \/ \E k \in Keys : TurnSettled(k)
  \/ TurnStarted
  \/ BecomeIdle
  \/ VisitOrReturn
  \/ ManualRecap
  \/ \E req \in inFlight : ResolveOk(req)
  \/ \E req \in inFlight : ResolveNull(req)
  \/ Dismiss
  \/ Press
  \/ Click
  \/ SwitchHome

Spec == Init /\ [][Next]_vars

\* Stale or mismatched async responses never alter the visible brief state.
StaleResponsesIgnored ==
  [][\A req \in inFlight :
       (~MatchesCurrent(req) /\ (ResolveOk(req) \/ ResolveNull(req)))
       => UNCHANGED <<vis, activeKey, hasText, manual>>]_vars

\* Returning without an idle gap never automatically reveals a hidden brief.
NoAutoRevealWithoutIdle ==
  [][(~idle /\ vis = "hidden" /\ VisitOrReturn) => vis' = "hidden"]_vars

\* Every newly opened brief starts with no armed press, so the press that opened it cannot close it.
OpeningPressNeverCloses ==
  [][token' # token => ~armed']_vars

\* A click whose press was not armed changes nothing.
UnarmedClickIgnored ==
  [][(~armed /\ Click) => UNCHANGED vars]_vars

\* words: The initial state satisfies the full inductive invariant.
LEMMA InitHolds == Init => Inv
  BY ConstantsOK DEF Init, Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, Homes, Tokens, Visibilities, Requests

\* words: Settling a turn preserves the inductive invariant.
LEMMA TurnSettledKeeps ==
  \A k \in Keys : Inv /\ TurnSettled(k) => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, TurnSettled, Homes, Tokens, Visibilities, Requests

\* words: Starting a new turn hides any brief and preserves the inductive invariant.
LEMMA TurnStartedKeeps == Inv /\ TurnStarted => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, TurnStarted, Homes, Tokens, LiveTokens, Visibilities, Requests

\* words: Becoming idle preserves the inductive invariant.
LEMMA BecomeIdleKeeps == Inv /\ BecomeIdle => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, BecomeIdle, Homes, Tokens, Visibilities, Requests

\* words: Visiting or returning to an agent preserves the inductive invariant.
LEMMA VisitOrReturnKeeps == Inv /\ VisitOrReturn => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, VisitOrReturn, Homes, Tokens, LiveTokens, Visibilities, Requests

\* words: Manual /recap preserves the inductive invariant.
LEMMA ManualRecapKeeps == Inv /\ ManualRecap => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, ManualRecap, Homes, Tokens, LiveTokens, Visibilities, Requests

\* words: A resolved brief with text preserves the inductive invariant.
LEMMA ResolveOkKeeps ==
  \A req \in inFlight : Inv /\ ResolveOk(req) => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, ResolveOk, MatchesCurrent, Homes, Tokens, LiveTokens, Visibilities, Requests

\* words: A null or unavailable brief response preserves the inductive invariant.
LEMMA ResolveNullKeeps ==
  \A req \in inFlight : Inv /\ ResolveNull(req) => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, ResolveNull, MatchesCurrent, Homes, Tokens, LiveTokens, Visibilities, Requests

\* words: Dismissing a brief preserves the inductive invariant.
LEMMA DismissKeeps == Inv /\ Dismiss => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, Dismiss, Homes, Tokens, LiveTokens, Visibilities, Requests

\* words: A press preserves the inductive invariant.
LEMMA PressKeeps == Inv /\ Press => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, Press, Homes, Tokens, Visibilities, Requests

\* words: A click anywhere preserves the inductive invariant.
LEMMA ClickKeeps == Inv /\ Click => Inv'
<1> SUFFICES ASSUME Inv, Click PROVE Inv'
  OBVIOUS
<1>1. CASE armed
  BY <1>1, DismissKeeps DEF Click
<1>2. CASE ~armed
  BY <1>2 DEF Click, Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking, InFlightTokenBound, ArmedOnlyWhileOpen, vars
<1>3. QED
  BY <1>1, <1>2

\* words: Switching homes resets local state and isolates prior in-flight requests.
LEMMA SwitchHomeKeeps == Inv /\ SwitchHome => Inv'
  BY ConstantsOK DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking,
                     InFlightTokenBound, ArmedOnlyWhileOpen, SwitchHome, Homes, Tokens, Visibilities, Requests

\* words: Every step of the state machine preserves the inductive invariant.
LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE \E k \in Keys : TurnSettled(k)
  BY <1>1, TurnSettledKeeps
<1>2. CASE TurnStarted
  BY <1>2, TurnStartedKeeps
<1>3. CASE BecomeIdle
  BY <1>3, BecomeIdleKeeps
<1>4. CASE VisitOrReturn
  BY <1>4, VisitOrReturnKeeps
<1>5. CASE ManualRecap
  BY <1>5, ManualRecapKeeps
<1>6. CASE \E req \in inFlight : ResolveOk(req)
  BY <1>6, ResolveOkKeeps
<1>7. CASE \E req \in inFlight : ResolveNull(req)
  BY <1>7, ResolveNullKeeps
<1>8. CASE Dismiss
  BY <1>8, DismissKeeps
<1>9. CASE SwitchHome
  BY <1>9, SwitchHomeKeeps
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF Inv, TypeOK, ShapeInv, NoBriefWithoutSettled, AutoNeverWhileWorking, InFlightTokenBound, ArmedOnlyWhileOpen, vars
<1>11. CASE Press
  BY <1>11, PressKeeps
<1>12. CASE Click
  BY <1>12, ClickKeeps
<1>13. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

\* words: The inductive invariant holds in every reachable state for all constant bounds.
THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

\* words: Stale or mismatched async responses never mutate the brief UI on any step.
LEMMA StaleResponsesStep ==
  \A req \in inFlight :
    (~MatchesCurrent(req) /\ (ResolveOk(req) \/ ResolveNull(req)))
    => UNCHANGED <<vis, activeKey, hasText, manual>>
  BY DEF ResolveOk, ResolveNull, MatchesCurrent

\* words: Stale or mismatched async responses are ignored throughout every behavior.
THEOREM AlwaysStaleResponsesIgnored == Spec => StaleResponsesIgnored
  BY StaleResponsesStep, PTL DEF Spec, StaleResponsesIgnored

\* words: Returning without an idle gap never reveals a hidden brief automatically on any step.
LEMMA NoAutoRevealStep ==
  (~idle /\ vis = "hidden" /\ VisitOrReturn) => vis' = "hidden"
  BY DEF VisitOrReturn

\* words: Returning without an idle gap never reveals a hidden brief automatically in any behavior.
THEOREM AlwaysNoAutoRevealWithoutIdle == Spec => NoAutoRevealWithoutIdle
  BY NoAutoRevealStep, PTL DEF Spec, NoAutoRevealWithoutIdle

\* words: A step that opens or closes a brief leaves no armed press behind.
LEMMA OpeningPressStep == Inv /\ [Next]_vars => (token' # token => ~armed')
  BY ConstantsOK DEF Inv, TypeOK, Next, TurnSettled, TurnStarted, BecomeIdle, VisitOrReturn, ManualRecap,
                     ResolveOk, ResolveNull, Dismiss, Press, Click, SwitchHome, Tokens, vars

\* words: The press that opened a brief never closes it in any behavior.
THEOREM AlwaysOpeningPressNeverCloses == Spec => OpeningPressNeverCloses
  BY AlwaysInv, OpeningPressStep, PTL DEF Spec, OpeningPressNeverCloses

\* words: A click whose press was not armed changes nothing on any step.
LEMMA UnarmedClickStep == (~armed /\ Click) => UNCHANGED vars
  BY DEF Click

\* words: A click whose press was not armed is ignored throughout every behavior.
THEOREM AlwaysUnarmedClickIgnored == Spec => UnarmedClickIgnored
  BY UnarmedClickStep, PTL DEF Spec, UnarmedClickIgnored
====
