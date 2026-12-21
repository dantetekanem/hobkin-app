---- MODULE VoiceBrainLifecycle ----
\* models: host/src/voice/brain.ts, host/src/voice/bridge.ts, ui/src/features/voice/store.ts
\* words: Voice Mode serializes persistent voice brain turns, supersedes older in-flight turns without stale delivery or dangling UI pills, and preserves unsettled verbatim speech across superseding turns. The user can talk over hobkin at any moment, and only Cancel, a newer request or the end of the session stops the work.
EXTENDS Naturals, TLAPS
CONSTANTS Requests, None, MaxGeneration
ASSUME ConstantsOK == None \notin Requests /\ MaxGeneration \in Nat

VARIABLES phase, owner, active, aborted, pill, delivered, verbatim, gen, closed, cancelled, talked
vars == <<phase, owner, active, aborted, pill, delivered, verbatim, gen, closed, cancelled, talked>>
\* cancelled and talked are history witnesses of what the user did. No guard depends on them.
user == <<cancelled, talked>>

InFlight == {"queued", "running", "settling"}
Terminal == {"replied", "errored", "superseded", "cancelled", "fenced"}

TypeOK ==
  /\ phase \in [Requests -> {"unused"} \cup InFlight \cup Terminal]
  /\ owner \in [Requests -> Nat]
  /\ active \in Requests \cup {None}
  /\ aborted \in [Requests -> BOOLEAN]
  /\ pill \in [Requests -> BOOLEAN]
  /\ delivered \in [Requests -> {"none", "reply", "error"}]
  /\ verbatim \in [Requests -> {"none", "unsettled", "consumed"}]
  /\ gen \in Nat
  /\ closed \in BOOLEAN
  /\ cancelled \in [Requests -> BOOLEAN]
  /\ talked \in [Requests -> BOOLEAN]

Init ==
  /\ phase = [r \in Requests |-> "unused"]
  /\ owner = [r \in Requests |-> 0]
  /\ active = None
  /\ aborted = [r \in Requests |-> FALSE]
  /\ pill = [r \in Requests |-> FALSE]
  /\ delivered = [r \in Requests |-> "none"]
  /\ verbatim = [r \in Requests |-> "none"]
  /\ gen = 0
  /\ closed = FALSE
  /\ cancelled = [r \in Requests |-> FALSE]
  /\ talked = [r \in Requests |-> FALSE]

\* code: host/src/voice/bridge.ts:2009
\* words: Admit a new brain turn, abort any superseded in-flight controller, light the UI Thinking pill, and attach unsettled verbatim speech.
SubmitThink(r) ==
  /\ ~closed /\ phase[r] = "unused"
  /\ phase' = [phase EXCEPT ![r] = "queued"]
  /\ owner' = [owner EXCEPT ![r] = gen]
  /\ active' = r
  /\ aborted' = [q \in Requests |-> IF q = r THEN FALSE ELSE IF phase[q] \in InFlight THEN TRUE ELSE aborted[q]]
  /\ pill' = [pill EXCEPT ![r] = TRUE]
  /\ verbatim' = [verbatim EXCEPT ![r] = "unsettled"]
  /\ UNCHANGED <<delivered, gen, closed, user>>

\* code: host/src/voice/brain.ts:679
\* words: Serialized tail queue starts session.prompt only when no other turn is running and this turn is not aborted.
EnterPrompt(r) ==
  /\ ~closed /\ phase[r] = "queued" /\ ~aborted[r]
  /\ \A q \in Requests : phase[q] # "running"
  /\ phase' = [phase EXCEPT ![r] = "running"]
  /\ UNCHANGED <<owner, active, aborted, pill, delivered, verbatim, gen, closed, user>>

\* code: host/src/voice/brain.ts:652
\* words: A queued turn that was already aborted before entering session.prompt skips the LLM call and proceeds to settlement.
SkipAbortedQueued(r) ==
  /\ phase[r] = "queued" /\ aborted[r]
  /\ phase' = [phase EXCEPT ![r] = "settling"]
  /\ UNCHANGED <<owner, active, aborted, pill, delivered, verbatim, gen, closed, user>>

\* code: host/src/voice/brain.ts:701
\* words: The running session.prompt finishes or halts on abort and returns control to executeBrainThink for guarded settlement.
FinishPrompt(r) ==
  /\ phase[r] = "running"
  /\ phase' = [phase EXCEPT ![r] = "settling"]
  /\ UNCHANGED <<owner, active, aborted, pill, delivered, verbatim, gen, closed, user>>

\* code: host/src/voice/bridge.ts:2055
\* words: Only the current unaborted active turn can advance the verbatim watermark, clear its UI pill, and enqueue [BRAIN REPLY].
SettleReply(r) ==
  /\ phase[r] = "settling" /\ ~closed /\ owner[r] = gen /\ ~aborted[r] /\ active = r
  /\ phase' = [phase EXCEPT ![r] = "replied"]
  /\ active' = None
  /\ pill' = [pill EXCEPT ![r] = FALSE]
  /\ delivered' = [delivered EXCEPT ![r] = "reply"]
  /\ verbatim' = [q \in Requests |-> IF q = r \/ verbatim[q] = "unsettled" THEN "consumed" ELSE verbatim[q]]
  /\ UNCHANGED <<owner, aborted, gen, closed, user>>

\* code: host/src/voice/bridge.ts:2087
\* words: An unaborted active turn failure clears its UI pill and reports the error without advancing the verbatim watermark.
SettleError(r) ==
  /\ phase[r] = "settling" /\ ~closed /\ owner[r] = gen /\ ~aborted[r] /\ active = r
  /\ phase' = [phase EXCEPT ![r] = "errored"]
  /\ active' = None
  /\ pill' = [pill EXCEPT ![r] = FALSE]
  /\ delivered' = [delivered EXCEPT ![r] = "error"]
  /\ UNCHANGED <<owner, aborted, verbatim, gen, closed, user>>

\* code: host/src/voice/bridge.ts:2049
\* words: A superseded turn always clears its UI pill (whether its promise resolved or rejected) and never enqueues a stale reply or error.
SettleSuperseded(r) ==
  /\ phase[r] = "settling" /\ ~closed /\ owner[r] = gen /\ active # r
  /\ phase' = [phase EXCEPT ![r] = "superseded"]
  /\ pill' = [pill EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<owner, active, aborted, delivered, verbatim, gen, closed, user>>

\* code: host/src/voice/bridge.ts:2049
\* words: A cancelled active turn clears its UI pill and active slot without enqueuing a reply or error.
SettleCancelled(r) ==
  /\ phase[r] = "settling" /\ ~closed /\ owner[r] = gen /\ aborted[r] /\ active = r
  /\ phase' = [phase EXCEPT ![r] = "cancelled"]
  /\ active' = None
  /\ pill' = [pill EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<owner, aborted, delivered, verbatim, gen, closed, user>>

\* code: host/src/voice/bridge.ts:1071
\* words: Only the user's explicit Cancel aborts the active brain controller.
CancelActive(r) ==
  /\ ~closed /\ active = r /\ phase[r] \in InFlight /\ ~aborted[r]
  /\ aborted' = [aborted EXCEPT ![r] = TRUE]
  /\ cancelled' = [cancelled EXCEPT ![r] = TRUE]
  /\ UNCHANGED <<phase, owner, active, pill, delivered, verbatim, gen, closed, talked>>

\* code: host/src/voice/bridge.ts:1068
\* words: Talking over hobkin stops its voice, and the provider may drop its open calls. The request goes on.
TalkOver(r) ==
  /\ ~closed /\ active = r /\ phase[r] \in InFlight /\ ~talked[r]
  /\ talked' = [talked EXCEPT ![r] = TRUE]
  /\ UNCHANGED <<phase, owner, active, aborted, pill, delivered, verbatim, gen, closed, cancelled>>

\* code: host/src/voice/bridge.ts:1144
\* words: Restarting the voice session increments generation, disposes the brain, aborts in-flight turns, and clears UI pills.
Restart ==
  /\ ~closed
  /\ gen' = gen + 1
  /\ active' = None
  /\ phase' = [r \in Requests |-> IF phase[r] \in InFlight THEN "fenced" ELSE phase[r]]
  /\ aborted' = [r \in Requests |-> IF phase[r] \in InFlight THEN TRUE ELSE aborted[r]]
  /\ pill' = [r \in Requests |-> IF phase[r] \in InFlight THEN FALSE ELSE pill[r]]
  /\ UNCHANGED <<owner, delivered, verbatim, closed, user>>

\* code: host/src/voice/bridge.ts:2368
\* words: Closing the voice session fences all in-flight brain work, disposes the brain, and clears UI pills.
CloseSession ==
  /\ ~closed
  /\ closed' = TRUE
  /\ gen' = gen + 1
  /\ active' = None
  /\ phase' = [r \in Requests |-> IF phase[r] \in InFlight THEN "fenced" ELSE phase[r]]
  /\ aborted' = [r \in Requests |-> IF phase[r] \in InFlight THEN TRUE ELSE aborted[r]]
  /\ pill' = [r \in Requests |-> IF phase[r] \in InFlight THEN FALSE ELSE pill[r]]
  /\ UNCHANGED <<owner, delivered, verbatim, user>>

Next ==
  \/ \E r \in Requests : SubmitThink(r)
  \/ \E r \in Requests : EnterPrompt(r)
  \/ \E r \in Requests : SkipAbortedQueued(r)
  \/ \E r \in Requests : FinishPrompt(r)
  \/ \E r \in Requests : SettleReply(r)
  \/ \E r \in Requests : SettleError(r)
  \/ \E r \in Requests : SettleSuperseded(r)
  \/ \E r \in Requests : SettleCancelled(r)
  \/ \E r \in Requests : CancelActive(r)
  \/ \E r \in Requests : TalkOver(r)
  \/ Restart
  \/ CloseSession

Spec == Init /\ [][Next]_vars

\* Generation is unbounded in the implementation; TLC explores up to MaxGeneration restarts.
SmallGeneration == gen <= MaxGeneration

\* words: At most one brain turn executes inside Pi AgentSession.prompt at any instant.
SinglePromptExecution ==
  \A a, b \in Requests : (phase[a] = "running" /\ phase[b] = "running") => a = b

\* words: Every active or in-flight brain turn belongs to the current open session generation; fenced turns belong to older generations.
ActiveOwnership ==
  /\ (active # None) => (~closed /\ phase[active] \in InFlight /\ owner[active] = gen)
  /\ \A r \in Requests : phase[r] \in InFlight => (~closed /\ owner[r] = gen)
  /\ \A r \in Requests : phase[r] = "fenced" => owner[r] < gen
  /\ \A r \in Requests : owner[r] <= gen

\* words: Every in-flight turn other than the latest active turn has its abort controller tripped.
SupersededAreAborted ==
  \A r \in Requests : (phase[r] \in InFlight /\ r # active) => aborted[r]

\* words: Superseded, cancelled, fenced, or in-flight turns never enqueue a stale brain reply or error.
NoStaleDelivery ==
  /\ \A r \in Requests : delivered[r] = "reply" => phase[r] = "replied"
  /\ \A r \in Requests : delivered[r] = "error" => phase[r] = "errored"
  /\ \A r \in Requests : phase[r] \in InFlight \cup {"unused", "superseded", "cancelled", "fenced"} => delivered[r] = "none"

\* words: The UI Thinking pill tracks in-flight brain turns exactly and can never leak after abort, supersede, restart, or close.
NoDanglingPill ==
  \A r \in Requests : pill[r] <=> (phase[r] \in InFlight)

\* words: Every replied turn consumed its verbatim transcript; unused turns carry no stale verbatim state.
VerbatimPreserved ==
  /\ \A r \in Requests : phase[r] = "replied" => verbatim[r] = "consumed"
  /\ \A r \in Requests : phase[r] = "unused" => verbatim[r] = "none"

\* words: The latest request is stopped only when the user pressed Cancel, however often they talked over hobkin.
OnlyCancelStops ==
  \A r \in Requests : (active = r /\ aborted[r]) => cancelled[r]

Inv ==
  /\ TypeOK
  /\ SinglePromptExecution
  /\ ActiveOwnership
  /\ SupersededAreAborted
  /\ NoStaleDelivery
  /\ NoDanglingPill
  /\ VerbatimPreserved
  /\ OnlyCancelStops

\* A terminal brain turn never changes phase or delivery status again.
AtMostOnce ==
  [][\A r \in Requests : phase[r] \in Terminal => (phase'[r] = phase[r] /\ delivered'[r] = delivered[r])]_vars

LEMMA InitHolds == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. ASSUME NEW r \in Requests, SubmitThink(r) PROVE Inv'
  <2>1. TypeOK'
    BY <1>1, ConstantsOK, SMTT(30) DEF Inv, TypeOK, user, InFlight, Terminal, SubmitThink
  <2>2. SinglePromptExecution' /\ SupersededAreAborted' /\ VerbatimPreserved'
    BY <1>1, ConstantsOK, SMTT(30) DEF Inv, TypeOK, SinglePromptExecution, SupersededAreAborted, ActiveOwnership, VerbatimPreserved, user, InFlight, Terminal, SubmitThink
  <2>3. ActiveOwnership'
    BY <1>1, ConstantsOK, SMTT(30) DEF Inv, TypeOK, ActiveOwnership, user, InFlight, Terminal, SubmitThink
  <2>4. NoStaleDelivery' /\ NoDanglingPill'
    BY <1>1, ConstantsOK, SMTT(30) DEF Inv, TypeOK, NoStaleDelivery, NoDanglingPill, user, InFlight, Terminal, SubmitThink
  <2>5. OnlyCancelStops'
    BY <1>1, ConstantsOK, SMTT(30) DEF Inv, TypeOK, OnlyCancelStops, user, SubmitThink
  <2>6. QED
    BY <2>1, <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>2. ASSUME NEW r \in Requests, EnterPrompt(r) PROVE Inv'
  BY <1>2, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, EnterPrompt
<1>3. ASSUME NEW r \in Requests, SkipAbortedQueued(r) PROVE Inv'
  BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, SkipAbortedQueued
<1>4. ASSUME NEW r \in Requests, FinishPrompt(r) PROVE Inv'
  BY <1>4, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, FinishPrompt
<1>5. ASSUME NEW r \in Requests, SettleReply(r) PROVE Inv'
  BY <1>5, ConstantsOK, SMTT(30) DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, SettleReply
<1>6. ASSUME NEW r \in Requests, SettleError(r) PROVE Inv'
  BY <1>6, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, SettleError
<1>7. ASSUME NEW r \in Requests, SettleSuperseded(r) PROVE Inv'
  BY <1>7, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, SettleSuperseded
<1>8. ASSUME NEW r \in Requests, SettleCancelled(r) PROVE Inv'
  BY <1>8, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, SettleCancelled
<1>9. ASSUME NEW r \in Requests, CancelActive(r) PROVE Inv'
  BY <1>9, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, CancelActive
<1>10. CASE Restart
  <2>1. TypeOK'
    BY <1>10, ConstantsOK, SMTT(30) DEF Inv, TypeOK, user, InFlight, Terminal, Restart
  <2>2. SinglePromptExecution' /\ SupersededAreAborted' /\ VerbatimPreserved'
    BY <1>10, SMT DEF Inv, TypeOK, SinglePromptExecution, SupersededAreAborted, VerbatimPreserved, InFlight, Terminal, Restart
  <2>3. ActiveOwnership'
    BY <1>10, ConstantsOK, SMTT(30) DEF Inv, TypeOK, ActiveOwnership, InFlight, Terminal, Restart
  <2>4. NoStaleDelivery' /\ NoDanglingPill'
    BY <1>10, SMT DEF Inv, TypeOK, NoStaleDelivery, NoDanglingPill, InFlight, Terminal, Restart
  <2>5. OnlyCancelStops'
    BY <1>10, ConstantsOK, SMTT(30) DEF OnlyCancelStops, Restart
  <2>6. QED
    BY <2>1, <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>11. CASE CloseSession
  <2>1. TypeOK'
    BY <1>11, ConstantsOK, SMTT(30) DEF Inv, TypeOK, user, InFlight, Terminal, CloseSession
  <2>2. SinglePromptExecution' /\ SupersededAreAborted' /\ VerbatimPreserved'
    BY <1>11, SMT DEF Inv, TypeOK, SinglePromptExecution, SupersededAreAborted, VerbatimPreserved, InFlight, Terminal, CloseSession
  <2>3. ActiveOwnership'
    BY <1>11, ConstantsOK, SMTT(30) DEF Inv, TypeOK, ActiveOwnership, InFlight, Terminal, CloseSession
  <2>4. NoStaleDelivery' /\ NoDanglingPill'
    BY <1>11, SMT DEF Inv, TypeOK, NoStaleDelivery, NoDanglingPill, InFlight, Terminal, CloseSession
  <2>5. OnlyCancelStops'
    BY <1>11, ConstantsOK, SMTT(30) DEF OnlyCancelStops, CloseSession
  <2>6. QED
    BY <2>1, <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>12. CASE UNCHANGED vars
  BY <1>12 DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, vars
<1>13. ASSUME NEW r \in Requests, TalkOver(r) PROVE Inv'
  BY <1>13, ConstantsOK, SMT DEF Inv, TypeOK, SinglePromptExecution, ActiveOwnership, SupersededAreAborted, NoStaleDelivery, NoDanglingPill, VerbatimPreserved, OnlyCancelStops, user, InFlight, Terminal, TalkOver
<1>14. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
