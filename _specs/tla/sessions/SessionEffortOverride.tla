---- MODULE SessionEffortOverride ----
\* models: packages/hobkin/src/cli/session.mjs, packages/hobkin/src/cli/session-jobs.mjs, packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/hobkins.mjs, packages/hobkin/src/cli/harnesses.mjs, host/src/claude-code/route.ts
\* words: Per-job Pi tier effort override protocol for ordinary and durable delegations without altering persistent tiers or silently falling back.
EXTENDS TLAPS

VARIABLES initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, fileKind, phase, rejectStage, requested, effective, prompted
vars == <<initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, fileKind, phase, rejectStage, requested, effective, prompted>>

\* words: Supported efforts for the tier's Pi model allow both lower and higher overrides relative to saved tier defaults.
Supported == {"low", "medium", "high", "xhigh"}
\* words: Syntactically valid Pi thinking levels include a level the selected model does not support.
AllPi == {"low", "medium", "high", "xhigh", "max"}
\* words: All possible caller override inputs including omitted default and invalid tokens.
OverrideInputs == {"none", "invalid"} \cup AllPi
\* words: Delegated session modes cover both ordinary background jobs and durable --keep conversations.
Modes == {"ordinary", "durable"}

\* words: Before dispatch, persistent tier, chat, and other-agent efforts are initialized and no job is queued or prompted.
Init ==
  /\ initTier \in {"high", "xhigh"}
  /\ savedTier = initTier
  /\ chatEffort = "xhigh"
  /\ otherEffort = "medium"
  /\ mode = "none"
  /\ override = "none"
  /\ hostSupports \in BOOLEAN
  /\ route \in {"pi", "external"}
  /\ fileKind = "none"
  /\ phase = "idle"
  /\ rejectStage = "none"
  /\ requested = "none"
  /\ effective = "none"
  /\ prompted = FALSE

\* code: packages/hobkin/src/cli/session.mjs:206
\* words: CLI preflight rejects invalid tokens, unsupported catalog levels, external tier routes, or an older live host before queueing anything.
RejectAtCli(m, ov) ==
  /\ phase = "idle"
  /\ m \in Modes
  /\ ov \in AllPi \cup {"invalid"}
  /\ (ov = "invalid" \/ ~hostSupports \/ ov \notin Supported \/ route = "external")
  /\ mode' = m
  /\ override' = ov
  /\ fileKind' = "none"
  /\ phase' = "rejected"
  /\ rejectStage' = "cli"
  /\ requested' = ov
  /\ effective' = "none"
  /\ prompted' = FALSE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, hostSupports, route>>

\* code: packages/hobkin/src/cli/session.mjs:171
\* words: A default tier session without an effort override queues a normal .json request at the tier's saved effort.
QueueDefault(m) ==
  /\ phase = "idle"
  /\ m \in Modes
  /\ mode' = m
  /\ override' = "none"
  /\ fileKind' = "json"
  /\ phase' = "queued"
  /\ rejectStage' = "none"
  /\ requested' = savedTier
  /\ effective' = "none"
  /\ prompted' = FALSE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, hostSupports, route>>

\* code: packages/hobkin/src/cli/session.mjs:171
\* words: A Pi effort override queues an isolated .effort request when the host advertises override support.
QueueOverride(m, ov) ==
  /\ phase = "idle"
  /\ m \in Modes
  /\ ov \in AllPi
  /\ hostSupports
  /\ mode' = m
  /\ override' = ov
  /\ fileKind' = "effort"
  /\ phase' = "queued"
  /\ rejectStage' = "none"
  /\ requested' = ov
  /\ effective' = "none"
  /\ prompted' = FALSE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, hostSupports, route>>

\* code: packages/hobkin/src/cli/home-lock.mjs:66
\* words: An older host taking over after queueing lacks override support and ignores .effort files instead of falling back.
HostDowngrade ==
  /\ phase = "queued"
  /\ fileKind = "effort"
  /\ hostSupports
  /\ hostSupports' = FALSE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, mode, override, route, fileKind, phase, rejectStage, requested, effective, prompted>>

\* code: packages/hobkin/src/cli/session-jobs.mjs:24
\* words: Any host dispatches an ordinary .json default-tier request.
DispatchDefault ==
  /\ phase = "queued"
  /\ fileKind = "json"
  /\ override = "none"
  /\ fileKind' = "none"
  /\ phase' = "dispatched"
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, rejectStage, requested, effective, prompted>>

\* code: packages/hobkin/src/cli/session-jobs.mjs:24
\* words: Only an updated host dispatches an isolated .effort request.
DispatchOverride ==
  /\ phase = "queued"
  /\ fileKind = "effort"
  /\ override \in AllPi
  /\ hostSupports
  /\ fileKind' = "none"
  /\ phase' = "dispatched"
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, rejectStage, requested, effective, prompted>>

\* code: host/src/claude-code/route.ts:385
\* words: Routing refuses a Pi effort override when the tier or session is routed to an external CLI harness.
RejectByRoute ==
  /\ phase = "dispatched"
  /\ override \in AllPi
  /\ route = "external"
  /\ phase' = "rejected"
  /\ rejectStage' = "route"
  /\ effective' = "none"
  /\ prompted' = FALSE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, fileKind, requested>>

\* code: packages/hobkin/src/cli/harnesses.mjs:470
\* words: Pi runtime verification records the observed clamped level and rejects before submitting any prompt when effort does not match.
RejectByRuntimeClamp(obs) ==
  /\ phase = "dispatched"
  /\ route = "pi"
  /\ obs \in Supported
  /\ obs # requested
  /\ phase' = "rejected"
  /\ rejectStage' = "runtime"
  /\ effective' = obs
  /\ prompted' = FALSE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, fileKind, requested>>

\* code: packages/hobkin/src/cli/harnesses.mjs:942
\* words: A prompt is submitted only once runtime confirms the exact requested effort on an allowed route.
ConfirmAndPrompt ==
  /\ phase = "dispatched"
  /\ requested \in Supported
  /\ (override = "none" \/ route = "pi")
  /\ phase' = "confirmed"
  /\ effective' = requested
  /\ prompted' = TRUE
  /\ UNCHANGED <<initTier, savedTier, chatEffort, otherEffort, mode, override, hostSupports, route, fileKind, rejectStage, requested>>

\* words: All state transitions of the per-job effort override lifecycle.
Next ==
  \/ \E m \in Modes, ov \in AllPi \cup {"invalid"} : RejectAtCli(m, ov)
  \/ \E m \in Modes : QueueDefault(m)
  \/ \E m \in Modes, ov \in AllPi : QueueOverride(m, ov)
  \/ HostDowngrade
  \/ DispatchDefault
  \/ DispatchOverride
  \/ RejectByRoute
  \/ \E obs \in Supported : RejectByRuntimeClamp(obs)
  \/ ConfirmAndPrompt

Spec == Init /\ [][Next]_vars

\* words: Every variable remains in its typed domain.
TypeOK ==
  /\ initTier \in {"high", "xhigh"}
  /\ savedTier \in {"high", "xhigh"}
  /\ chatEffort \in Supported
  /\ otherEffort \in Supported
  /\ mode \in Modes \cup {"none"}
  /\ override \in OverrideInputs
  /\ hostSupports \in BOOLEAN
  /\ route \in {"pi", "external"}
  /\ fileKind \in {"none", "json", "effort"}
  /\ phase \in {"idle", "queued", "dispatched", "confirmed", "rejected"}
  /\ rejectStage \in {"none", "cli", "route", "runtime"}
  /\ requested \in OverrideInputs
  /\ effective \in Supported \cup {"none"}
  /\ prompted \in BOOLEAN

\* words: Persistent tier, current chat, and other agents are never modified by per-job effort overrides.
PersistentUntouched ==
  /\ savedTier = initTier
  /\ chatEffort = "xhigh"
  /\ otherEffort = "medium"

\* words: No prompt is ever submitted with a mismatched, unsupported, external-routed, or old-host override.
NoSilentFallback ==
  prompted =>
    /\ phase = "confirmed"
    /\ effective = requested
    /\ requested \in Supported
    /\ (override # "none" => route = "pi" /\ hostSupports)

\* words: Requested vs effective evidence is truthful in both confirmed and rejected terminal states.
HonestEvidence ==
  /\ (phase = "confirmed" => prompted /\ rejectStage = "none" /\ effective = requested /\ effective \in Supported)
  /\ (phase = "rejected" => /\ ~prompted
                            /\ rejectStage \in {"cli", "route", "runtime"}
                            /\ (rejectStage = "cli" => effective = "none")
                            /\ (rejectStage = "route" => effective = "none" /\ route = "external")
                            /\ (rejectStage = "runtime" => effective \in Supported /\ effective # requested))
  /\ (phase \in {"idle", "queued", "dispatched"} => ~prompted /\ rejectStage = "none" /\ effective = "none")

\* words: Omitting --effort preserves the saved tier default effort unchanged.
DefaultUnchanged ==
  (override = "none" /\ phase \in {"queued", "dispatched", "confirmed"}) => requested = savedTier

\* words: An older host without override support can never dispatch or confirm an overridden request.
OldHostNeverTakesOverride ==
  (override # "none" /\ ~hostSupports) => phase \notin {"dispatched", "confirmed"}

\* words: Request files stay isolated by extension and match the override state.
FileIsolation ==
  /\ (fileKind = "effort" => override \in AllPi /\ phase = "queued" /\ requested = override)
  /\ (fileKind = "json" => override = "none" /\ phase = "queued" /\ requested = savedTier)
  /\ (phase = "queued" => fileKind \in {"json", "effort"})
  /\ (phase # "queued" => fileKind = "none")
  /\ (phase = "dispatched" => (override = "none" \/ (override \in AllPi /\ hostSupports)))
  /\ (phase = "confirmed" => (override = "none" \/ (override \in AllPi /\ hostSupports /\ route = "pi")))

\* words: Full inductive invariant combining all safety properties.
Safe ==
  /\ TypeOK
  /\ PersistentUntouched
  /\ NoSilentFallback
  /\ HonestEvidence
  /\ DefaultUnchanged
  /\ OldHostNeverTakesOverride
  /\ FileIsolation

THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, Supported, AllPi, OverrideInputs, Modes

THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE \E m \in Modes, ov \in AllPi \cup {"invalid"} : RejectAtCli(m, ov)
  BY <1>1, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, RejectAtCli, Supported, AllPi, OverrideInputs, Modes
<1>2. CASE \E m \in Modes : QueueDefault(m)
  BY <1>2, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, QueueDefault, Supported, AllPi, OverrideInputs, Modes
<1>3. CASE \E m \in Modes, ov \in AllPi : QueueOverride(m, ov)
  BY <1>3, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, QueueOverride, Supported, AllPi, OverrideInputs, Modes
<1>4. CASE HostDowngrade
  BY <1>4, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, HostDowngrade, Supported, AllPi, OverrideInputs, Modes
<1>5. CASE DispatchDefault
  BY <1>5, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, DispatchDefault, Supported, AllPi, OverrideInputs, Modes
<1>6. CASE DispatchOverride
  BY <1>6, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, DispatchOverride, Supported, AllPi, OverrideInputs, Modes
<1>7. CASE RejectByRoute
  BY <1>7, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, RejectByRoute, Supported, AllPi, OverrideInputs, Modes
<1>8. CASE \E obs \in Supported : RejectByRuntimeClamp(obs)
  BY <1>8, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, RejectByRuntimeClamp, Supported, AllPi, OverrideInputs, Modes
<1>9. CASE ConfirmAndPrompt
  BY <1>9, SMT DEF Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation, ConfirmAndPrompt, Supported, AllPi, OverrideInputs, Modes
<1>10. CASE UNCHANGED vars
  BY <1>10, SMT DEF vars, Safe, TypeOK, PersistentUntouched, NoSilentFallback, HonestEvidence, DefaultUnchanged, OldHostNeverTakesOverride, FileIsolation
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
====
