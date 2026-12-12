---- MODULE AntigravityHandoff ----
\* models: packages/hobkin/src/cli/hobkins.mjs
\* words: Pi to Antigravity handoff lifecycle for one local durable hobkin after a Google AI Ultra allowance failure.
EXTENDS Naturals, TLAPS
CONSTANT MaxTurns
VARIABLES state, engine, turns, lastRunHarness, lastOutcome, closing, handoffSource, handoffs
vars == <<state, engine, turns, lastRunHarness, lastOutcome, closing, handoffSource, handoffs>>

\* words: A local durable hobkin starts waiting on Pi with no turns and no prior handoff.
Init ==
  /\ state = "waiting"
  /\ engine = "pi"
  /\ turns = 0
  /\ lastRunHarness = "none"
  /\ lastOutcome = "none"
  /\ closing = FALSE
  /\ handoffSource = 0
  /\ handoffs = 0

\* code: packages/hobkin/src/cli/hobkins.mjs:115
\* words: A handoff to Antigravity is proposed only when waiting on Pi after a Pi Google AI Ultra allowance failure.
OfferActive ==
  /\ state = "waiting"
  /\ engine = "pi"
  /\ turns > 0
  /\ lastRunHarness = "pi"
  /\ lastOutcome = "ultra_limit"

\* code: packages/hobkin/src/cli/hobkins.mjs:869
\* words: Sending a user message starts a new turn on the current engine without admitting a handoff.
SendTurn ==
  /\ state = "waiting"
  /\ ~closing
  /\ turns < MaxTurns
  /\ state' = "working"
  /\ turns' = turns + 1
  /\ lastRunHarness' = engine
  /\ lastOutcome' = "none"
  /\ UNCHANGED <<engine, closing, handoffSource, handoffs>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1152
\* words: Completing a turn returns the hobkin to waiting with no handoff offer.
FinishOk ==
  /\ state = "working"
  /\ state' = "waiting"
  /\ lastOutcome' = "ok"
  /\ UNCHANGED <<engine, turns, lastRunHarness, closing, handoffSource, handoffs>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1152
\* words: Any non-allowance failure returns the hobkin to waiting without offering an Antigravity handoff.
FinishOtherFail ==
  /\ state = "working"
  /\ state' = "waiting"
  /\ lastOutcome' = "other_fail"
  /\ UNCHANGED <<engine, turns, lastRunHarness, closing, handoffSource, handoffs>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1152
\* words: A Pi turn failing on Google AI Ultra's third-party allowance returns to waiting with the handoff offer active.
FinishUltraLimit ==
  /\ state = "working"
  /\ lastRunHarness = "pi"
  /\ state' = "waiting"
  /\ lastOutcome' = "ultra_limit"
  /\ UNCHANGED <<engine, turns, lastRunHarness, closing, handoffSource, handoffs>>

\* code: packages/hobkin/src/cli/hobkins.mjs:716
\* words: Accepting the handoff atomically switches the hobkin from Pi to Antigravity and starts the continuation turn.
HandoffToAntigravity(fromTurn) ==
  /\ OfferActive
  /\ ~closing
  /\ fromTurn = turns
  /\ turns < MaxTurns
  /\ engine' = "antigravity"
  /\ state' = "working"
  /\ turns' = turns + 1
  /\ lastRunHarness' = "antigravity"
  /\ lastOutcome' = "none"
  /\ handoffSource' = fromTurn
  /\ handoffs' = handoffs + 1
  /\ UNCHANGED closing

\* code: packages/hobkin/src/cli/hobkins.mjs:1344
\* words: Starting close locks out new turns and handoffs while teardown runs.
BeginClose ==
  /\ state # "ended"
  /\ ~closing
  /\ closing' = TRUE
  /\ UNCHANGED <<state, engine, turns, lastRunHarness, lastOutcome, handoffSource, handoffs>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1344
\* words: Committing close ends the conversation and clears the closing lock.
CommitClose ==
  /\ state # "ended"
  /\ closing
  /\ state' = "ended"
  /\ closing' = FALSE
  /\ UNCHANGED <<engine, turns, lastRunHarness, lastOutcome, handoffSource, handoffs>>

\* words: Every state transition of the Pi-to-Antigravity durable handoff lifecycle.
Next ==
  \/ SendTurn
  \/ FinishOk
  \/ FinishOtherFail
  \/ FinishUltraLimit
  \/ \E fromTurn \in 1..MaxTurns : HandoffToAntigravity(fromTurn)
  \/ BeginClose
  \/ CommitClose

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ MaxTurns \in Nat
  /\ state \in {"waiting", "working", "ended"}
  /\ engine \in {"pi", "antigravity"}
  /\ turns \in 0..MaxTurns
  /\ lastRunHarness \in {"none", "pi", "antigravity"}
  /\ lastOutcome \in {"none", "ok", "other_fail", "ultra_limit"}
  /\ closing \in BOOLEAN
  /\ handoffSource \in 0..MaxTurns
  /\ handoffs \in 0..1

\* words: At most one handoff can occur, Antigravity conversations never offer a Pi handoff, and ended conversations never stay closing or offer handoff.
Safe ==
  /\ TypeOK
  /\ (handoffs = 0 <=> engine = "pi")
  /\ (handoffs = 0 => handoffSource = 0)
  /\ (handoffs = 1 => /\ engine = "antigravity"
                      /\ handoffSource > 0
                      /\ turns > handoffSource)
  /\ (engine = "antigravity" => lastRunHarness = "antigravity")
  /\ (lastOutcome = "ultra_limit" => lastRunHarness = "pi")
  /\ (engine = "antigravity" => ~OfferActive)
  /\ (state = "ended" => ~closing /\ ~OfferActive)
  /\ (turns = 0 => lastRunHarness = "none" /\ lastOutcome = "none" /\ state # "working")

THEOREM InitialSafety == MaxTurns \in Nat /\ Init => Safe
BY SMT DEF Init, Safe, TypeOK, OfferActive

THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE SendTurn
  BY <1>1, SMT DEF Safe, TypeOK, OfferActive, SendTurn
<1>2. CASE FinishOk
  BY <1>2, SMT DEF Safe, TypeOK, OfferActive, FinishOk
<1>3. CASE FinishOtherFail
  BY <1>3, SMT DEF Safe, TypeOK, OfferActive, FinishOtherFail
<1>4. CASE FinishUltraLimit
  BY <1>4, SMT DEF Safe, TypeOK, OfferActive, FinishUltraLimit
<1>5. CASE \E fromTurn \in 1..MaxTurns : HandoffToAntigravity(fromTurn)
  BY <1>5, SMT DEF Safe, TypeOK, OfferActive, HandoffToAntigravity
<1>6. CASE BeginClose
  BY <1>6, SMT DEF Safe, TypeOK, OfferActive, BeginClose
<1>7. CASE CommitClose
  BY <1>7, SMT DEF Safe, TypeOK, OfferActive, CommitClose
<1>8. CASE UNCHANGED vars
  BY <1>8, SMT DEF vars, Safe, TypeOK, OfferActive
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysSafe == MaxTurns \in Nat /\ Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
====
