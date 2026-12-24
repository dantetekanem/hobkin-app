---- MODULE ClaudeTurnEnd ----
\* models: host/src/claude-code/harness.ts, host/src/claude-code/agents.ts
\* words: A result and idle (or a legacy result) close Claude's input unless an interrupted turn is still waiting for message replay.
EXTENDS TLAPS

\* Model one outstanding interrupt and whether a callback is armed, not timer duration or child exit.
\* History exists only to distinguish actions for coverage; no guard or safety rule reads it.
VARIABLES session, result, pending, timer, inputOpen, history

\* words: The complete state tuple, including coverage history.
vars == <<session, result, pending, timer, inputOpen, history>>

\* words: Child input is open before session status, result or interrupt is known.
Init == /\ session = "unknown" /\ result = FALSE /\ pending = FALSE
        /\ timer = FALSE /\ inputOpen = TRUE /\ history = {}

\* words: Each field stays within the values represented by this model.
TypeOK == /\ session \in {"unknown", "idle", "running", "requires_action"}
          /\ result \in BOOLEAN /\ pending \in BOOLEAN /\ timer \in BOOLEAN /\ inputOpen \in BOOLEAN
          /\ history \subseteq {"interrupt", "taken", "timeout", "stop", "queued"}

\* code: host/src/claude-code/harness.ts:717
\* words: Sending an interrupt waits for its replay and clears the previous result.
Interrupt == /\ inputOpen /\ ~pending /\ pending' = TRUE /\ result' = FALSE
             /\ history' = history \cup {"interrupt"} /\ UNCHANGED <<session, timer, inputOpen>>

\* code: host/src/claude-code/harness.ts:720
\* words: Queuing more input makes the previous result insufficient to end the turn.
Queued == /\ inputOpen /\ result' = FALSE /\ history' = history \cup {"queued"}
          /\ UNCHANGED <<session, pending, timer, inputOpen>>

\* code: host/src/claude-code/harness.ts:625
\* words: The matching replay clears the outstanding interrupt, cancels its grace timer, and clears any earlier result so a trailing idle event cannot close input.
Taken == /\ pending /\ pending' = FALSE /\ timer' = FALSE /\ result' = FALSE /\ history' = history \cup {"taken"}
         /\ UNCHANGED <<session, inputOpen>>

\* code: host/src/claude-code/harness.ts:648
\* words: The child reports a running session or one requiring an action.
Active == /\ inputOpen /\ session' \in {"running", "requires_action"}
          /\ UNCHANGED <<result, pending, timer, inputOpen, history>>

\* code: host/src/claude-code/harness.ts:649
\* words: An idle report rechecks whether the result may close input or needs a grace period.
Idle == /\ inputOpen /\ session' = "idle" /\ timer' = (timer \/ (result /\ pending))
        /\ inputOpen' = (~result \/ pending) /\ UNCHANGED <<result, pending, history>>

\* code: host/src/claude-code/harness.ts:651
\* words: A result seen with an idle or legacy session rechecks the end-of-input rule.
Result == /\ inputOpen /\ result' = TRUE /\ timer' = (timer \/ (pending /\ session \in {"unknown", "idle"}))
          /\ inputOpen' = (pending \/ session \notin {"unknown", "idle"}) /\ UNCHANGED <<session, pending, history>>

\* code: host/src/claude-code/harness.ts:623
\* words: An expired grace period clears the unresolved interrupt and closes input.
Timeout == /\ timer /\ pending' = FALSE /\ timer' = FALSE /\ inputOpen' = FALSE
           /\ history' = history \cup {"timeout"} /\ UNCHANGED <<session, result>>

\* code: host/src/claude-code/harness.ts:673
\* words: Explicit stop closes child input independently of normal completion.
Stop == /\ inputOpen /\ inputOpen' = FALSE /\ history' = history \cup {"stop"}
        /\ UNCHANGED <<session, result, pending, timer>>

\* words: One modeled turn event may advance the state.
Next == Interrupt \/ Queued \/ Taken \/ Active \/ Idle \/ Result \/ Timeout \/ Stop

\* words: Start in the initial state, then take only modeled events or leave the state unchanged.
Spec == Init /\ [][Next]_vars

\* words: An armed grace timer requires an interrupt still awaiting replay.
ActiveInterruptGrace == timer => pending

\* words: Normal idle or result processing must leave input open for an outstanding interrupt.
GraceNeverClosesStep == (inputOpen /\ pending /\ (Idle \/ Result)) => inputOpen'

\* words: The normal-completion rule holds for every step of the run.
GraceNeverClosesInput == [][GraceNeverClosesStep]_vars

\* words: Types and timer ownership hold together in all reachable states.
Safe == TypeOK /\ ActiveInterruptGrace

LEMMA InitialSafe == Init => Safe
BY SMT DEF Init, Safe, TypeOK, ActiveInterruptGrace

LEMMA PreservedSafe == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, ActiveInterruptGrace, Next, vars,
           Interrupt, Queued, Taken, Active, Idle, Result, Timeout, Stop

THEOREM StateSafety == Spec => []Safe
BY InitialSafe, PreservedSafe, PTL DEF Spec

LEMMA NormalCompletionProtectsReplay == GraceNeverClosesStep
BY SMT DEF GraceNeverClosesStep, Idle, Result

THEOREM ActionSafety == Spec => GraceNeverClosesInput
BY NormalCompletionProtectsReplay, PTL DEF GraceNeverClosesInput
====
