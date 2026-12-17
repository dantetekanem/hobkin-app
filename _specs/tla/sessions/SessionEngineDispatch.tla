---- MODULE SessionEngineDispatch ----
\* models: packages/hobkin/src/cli/session.mjs, packages/hobkin/src/cli/session-jobs.mjs, packages/hobkin/src/cli/application.mjs, host/src/claude-code/route.ts
\* words: Local session dispatch for tier-routed and explicit Antigravity/Claude Code jobs and durable --keep conversations without silent Pi fallback.
EXTENDS TLAPS

VARIABLES mode, kind, tierRoute, hostEnginePins, claudeInstalled, agyInstalled, fileKind, phase, startedOn
vars == <<mode, kind, tierRoute, hostEnginePins, claudeInstalled, agyInstalled, fileKind, phase, startedOn>>

Modes == {"job", "keep"}
Kinds == {"tier", "pin-claude", "pin-antigravity"}
Routes == {"pi", "claude", "antigravity", "conflict"}
FileKinds == {"none", "json", "pin", "keep-pin"}
Phases == {"idle", "queued", "started", "failed"}
Targets == {"none", "pi", "claude", "antigravity"}

\* words: Determine whether a request requires updated host engine pin capability.
NeedsEnginePins(m, k) == k = "pin-antigravity" \/ (k = "pin-claude" /\ m = "keep")

\* words: Target engine implied by request kind and configured tier override.
TargetOf(k, r) ==
  IF k = "pin-antigravity" THEN "antigravity"
  ELSE IF k = "pin-claude" THEN "claude"
  ELSE IF r = "antigravity" THEN "antigravity"
  ELSE IF r = "claude" THEN "claude"
  ELSE IF r = "pi" THEN "pi"
  ELSE "none"

\* words: Before dispatch, no session is queued or started; host capabilities and CLI availability are fixed for the dispatch.
Init ==
  /\ mode = "job"
  /\ kind = "tier"
  /\ tierRoute \in Routes
  /\ hostEnginePins \in BOOLEAN
  /\ claudeInstalled \in BOOLEAN
  /\ agyInstalled \in BOOLEAN
  /\ fileKind = "none"
  /\ phase = "idle"
  /\ startedOn = "none"

\* code: packages/hobkin/src/cli/session.mjs:204
\* words: CLI refuses Antigravity or kept engine pins when the live host does not advertise sessionEnginePins.
RejectAtCli(m, k) ==
  /\ phase = "idle"
  /\ m \in Modes
  /\ k \in Kinds
  /\ NeedsEnginePins(m, k)
  /\ ~hostEnginePins
  /\ mode' = m
  /\ kind' = k
  /\ fileKind' = "none"
  /\ phase' = "failed"
  /\ startedOn' = "none"
  /\ UNCHANGED <<tierRoute, hostEnginePins, claudeInstalled, agyInstalled>>

\* code: packages/hobkin/src/cli/session.mjs:171
\* words: Queue a tier-routed session (.json), a pinned job (.pin), or a kept pinned durable hobkin (.keep-pin).
Queue(m, k) ==
  /\ phase = "idle"
  /\ m \in Modes
  /\ k \in Kinds
  /\ (NeedsEnginePins(m, k) => hostEnginePins)
  /\ mode' = m
  /\ kind' = k
  /\ fileKind' = IF k = "tier" THEN "json" ELSE IF m = "keep" THEN "keep-pin" ELSE "pin"
  /\ phase' = "queued"
  /\ startedOn' = "none"
  /\ UNCHANGED <<tierRoute, hostEnginePins, claudeInstalled, agyInstalled>>

\* code: packages/hobkin/src/cli/home-lock.mjs:66
\* words: An older host taking over after queueing loses sessionEnginePins and ignores .keep-pin and Antigravity .pin files.
HostDowngrade ==
  /\ phase = "queued"
  /\ hostEnginePins
  /\ hostEnginePins' = FALSE
  /\ UNCHANGED <<mode, kind, tierRoute, claudeInstalled, agyInstalled, fileKind, phase, startedOn>>

\* code: packages/hobkin/src/cli/session-jobs.mjs:24, host/src/claude-code/route.ts:212
\* words: Dispatch fails closed when host lacks capability, tier routes conflict, or the required external CLI is missing.
DispatchFail ==
  /\ phase = "queued"
  /\ \/ (NeedsEnginePins(mode, kind) /\ ~hostEnginePins)
     \/ (kind = "tier" /\ tierRoute = "conflict")
     \/ (TargetOf(kind, tierRoute) = "antigravity" /\ ~agyInstalled)
     \/ (TargetOf(kind, tierRoute) = "claude" /\ ~claudeInstalled)
  /\ fileKind' = "none"
  /\ phase' = "failed"
  /\ startedOn' = "none"
  /\ UNCHANGED <<mode, kind, tierRoute, hostEnginePins, claudeInstalled, agyInstalled>>

\* code: packages/hobkin/src/cli/session-jobs.mjs:96, host/src/claude-code/route.ts:375
\* words: Dispatch starts the job or durable hobkin on its exact resolved engine once capability and CLI checks pass.
DispatchStart ==
  /\ phase = "queued"
  /\ (NeedsEnginePins(mode, kind) => hostEnginePins)
  /\ ~(kind = "tier" /\ tierRoute = "conflict")
  /\ (TargetOf(kind, tierRoute) = "antigravity" => agyInstalled)
  /\ (TargetOf(kind, tierRoute) = "claude" => claudeInstalled)
  /\ fileKind' = "none"
  /\ phase' = "started"
  /\ startedOn' = TargetOf(kind, tierRoute)
  /\ UNCHANGED <<mode, kind, tierRoute, hostEnginePins, claudeInstalled, agyInstalled>>

Next ==
  \/ \E m \in Modes, k \in Kinds : RejectAtCli(m, k) \/ Queue(m, k)
  \/ HostDowngrade
  \/ DispatchFail
  \/ DispatchStart

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mode \in Modes
  /\ kind \in Kinds
  /\ tierRoute \in Routes
  /\ hostEnginePins \in BOOLEAN
  /\ claudeInstalled \in BOOLEAN
  /\ agyInstalled \in BOOLEAN
  /\ fileKind \in FileKinds
  /\ phase \in Phases
  /\ startedOn \in Targets

\* words: A session starts on Pi only when it is a tier request whose configured tier resolves to Pi.
NoSilentPiFallback ==
  startedOn = "pi" => (kind = "tier" /\ tierRoute = "pi")

\* words: Request extensions stay strictly isolated by kind and durable mode.
FileIsolation ==
  /\ (fileKind = "json" => phase = "queued" /\ kind = "tier")
  /\ (fileKind = "pin" => phase = "queued" /\ kind \in {"pin-claude", "pin-antigravity"} /\ mode = "job")
  /\ (fileKind = "keep-pin" => phase = "queued" /\ kind \in {"pin-claude", "pin-antigravity"} /\ mode = "keep")
  /\ (phase = "queued" => fileKind # "none")
  /\ (phase # "queued" => fileKind = "none")

\* words: An Antigravity or kept engine pin never starts on a host lacking sessionEnginePins.
OldHostNeverTakesEnginePin ==
  (NeedsEnginePins(mode, kind) /\ ~hostEnginePins) => phase # "started"

\* words: No started run ever runs on a missing external CLI or conflicting tier route.
ExactTargetSafe ==
  phase = "started" =>
    /\ startedOn = TargetOf(kind, tierRoute)
    /\ startedOn # "none"
    /\ ~(kind = "tier" /\ tierRoute = "conflict")
    /\ (startedOn = "antigravity" => agyInstalled)
    /\ (startedOn = "claude" => claudeInstalled)
    /\ (NeedsEnginePins(mode, kind) => hostEnginePins)

\* words: Only started runs carry a non-none startedOn engine.
StartedTargetSynced ==
  (phase # "started") => startedOn = "none"

Safe ==
  /\ TypeOK
  /\ NoSilentPiFallback
  /\ FileIsolation
  /\ OldHostNeverTakesEnginePin
  /\ ExactTargetSafe
  /\ StartedTargetSynced

THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced, Modes, Kinds, Routes, FileKinds, Phases, Targets, NeedsEnginePins, TargetOf

THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE \E m \in Modes, k \in Kinds : RejectAtCli(m, k)
  BY <1>1, SMT DEF Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced, RejectAtCli, Modes, Kinds, Routes, FileKinds, Phases, Targets, NeedsEnginePins, TargetOf
<1>2. CASE \E m \in Modes, k \in Kinds : Queue(m, k)
  BY <1>2, SMT DEF Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced, Queue, Modes, Kinds, Routes, FileKinds, Phases, Targets, NeedsEnginePins, TargetOf
<1>3. CASE HostDowngrade
  BY <1>3, SMT DEF Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced, HostDowngrade, Modes, Kinds, Routes, FileKinds, Phases, Targets, NeedsEnginePins, TargetOf
<1>4. CASE DispatchFail
  BY <1>4, SMT DEF Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced, DispatchFail, Modes, Kinds, Routes, FileKinds, Phases, Targets, NeedsEnginePins, TargetOf
<1>5. CASE DispatchStart
  BY <1>5, SMT DEF Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced, DispatchStart, Modes, Kinds, Routes, FileKinds, Phases, Targets, NeedsEnginePins, TargetOf
<1>6. CASE UNCHANGED vars
  BY <1>6, SMT DEF vars, Safe, TypeOK, NoSilentPiFallback, FileIsolation, OldHostNeverTakesEnginePin, ExactTargetSafe, StartedTargetSynced
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
====
