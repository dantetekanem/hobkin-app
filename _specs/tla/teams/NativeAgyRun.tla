---- MODULE NativeAgyRun ----
\* models: ../pi-extended-teams/extensions/agents/agy-acp.ts
\* words: One native ACP run verifies config before one prompt, grants only explicitly approved in-workspace write access, and publishes only after bounded process cleanup.
EXTENDS Naturals, FiniteSets, TLAPS

CONSTANTS PermissionIds, NoPermission
ASSUME ConstantsOK == PermissionIds # {} /\ NoPermission \notin PermissionIds

InputKinds == {"safeWriteOnce", "invalid"}
Phases == {"new", "started", "configured", "prompting", "turn-ready", "failed"}
ExitStates == {"notStarted", "alive", "eofWait", "termWait", "killWait", "exited", "unverified"}
WaitStates == {"eofWait", "termWait", "killWait"}
BlockedReasons == {"end_turn", "cancelled", "refusal"}
PromptReasons == BlockedReasons \cup {"other"}

VARIABLES phase, harness, config, promptCount, role, requestInput,
          requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
          pending, permissionDenied, admissionOpen, aborted, answer, reason,
          exitState, exitWindows, cleanupDone, report, successCount

\* words: Every variable, for unchanged steps and the proof.
vars == <<phase, harness, config, promptCount, role, requestInput,
          requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
          pending, permissionDenied, admissionOpen, aborted, answer, reason,
          exitState, exitWindows, cleanupDone, report, successCount>>

\* words: Permission input is either a write-role, matching native request for one safe in-workspace edit option, or an input the controller must deny.
TypeOK ==
  /\ phase \in Phases
  /\ harness \in {"native", "fallback"}
  /\ config \in {"unchecked", "exact", "mismatch"}
  /\ promptCount \in 0..1
  /\ role \in {"read", "write"}
  /\ requestInput \in [PermissionIds -> InputKinds]
  /\ requested \subseteq PermissionIds
  /\ eligible \subseteq PermissionIds
  /\ approved \subseteq PermissionIds
  /\ allowed \subseteq PermissionIds
  /\ deniedRequests \subseteq PermissionIds
  /\ cancelledRequests \subseteq PermissionIds
  /\ pending \in PermissionIds \cup {NoPermission}
  /\ permissionDenied \in BOOLEAN
  /\ admissionOpen \in BOOLEAN
  /\ aborted \in BOOLEAN
  /\ answer \in BOOLEAN
  /\ reason \in PromptReasons \cup {"none"}
  /\ exitState \in ExitStates
  /\ exitWindows \in 0..3
  /\ cleanupDone \in BOOLEAN
  /\ report \in {"none", "succeeded", "blocked"}
  /\ successCount \in 0..1

\* words: One run starts native, without a prompt, grant, process or report.
Init ==
  /\ phase = "new"
  /\ harness = "native"
  /\ config = "unchecked"
  /\ promptCount = 0
  /\ role \in {"read", "write"}
  /\ requestInput \in [PermissionIds -> InputKinds]
  /\ requested = {}
  /\ eligible = {}
  /\ approved = {}
  /\ allowed = {}
  /\ deniedRequests = {}
  /\ cancelledRequests = {}
  /\ pending = NoPermission
  /\ permissionDenied = FALSE
  /\ admissionOpen = FALSE
  /\ aborted = FALSE
  /\ answer = FALSE
  /\ reason = "none"
  /\ exitState = "notStarted"
  /\ exitWindows = 0
  /\ cleanupDone = FALSE
  /\ report = "none"
  /\ successCount = 0

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:296
\* words: Start the native Antigravity process; this machine has no alternate harness transition.
StartNative ==
  /\ phase = "new"
  /\ harness = "native"
  /\ exitState = "notStarted"
  /\ ~aborted
  /\ phase' = "started"
  /\ exitState' = "alive"
  /\ UNCHANGED <<harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:315
\* words: Confirm the exact requested model, thought level and default mode, or fail without prompting.
SetConfig ==
  /\ phase = "started"
  /\ exitState = "alive"
  /\ config = "unchecked"
  /\ config' \in {"exact", "mismatch"}
  /\ phase' = IF config' = "exact" THEN "configured" ELSE "failed"
  /\ UNCHANGED <<harness, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:322
\* words: Send the sole prompt only after all expected configuration values were confirmed.
PromptOnce ==
  /\ phase = "configured"
  /\ config = "exact"
  /\ exitState = "alive"
  /\ promptCount = 0
  /\ ~aborted
  /\ phase' = "prompting"
  /\ promptCount' = 1
  /\ admissionOpen' = TRUE
  /\ UNCHANGED <<harness, config, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:260
\* words: Accept only a live text answer chunk for the current native session.
AnswerChunk ==
  /\ phase = "prompting"
  /\ ~aborted
  /\ ~answer
  /\ answer' = TRUE
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:40
\* words: Admit one permission request only for a live write-role edit with one valid allow-once option and a canonical in-workspace target.
AskSafePermission(r) ==
  /\ r \in PermissionIds
  /\ phase = "prompting"
  /\ admissionOpen
  /\ ~aborted
  /\ role = "write"
  /\ requestInput[r] = "safeWriteOnce"
  /\ pending = NoPermission
  /\ r \notin requested
  /\ requested' = requested \cup {r}
  /\ eligible' = eligible \cup {r}
  /\ pending' = r
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  approved, allowed, deniedRequests, cancelledRequests,
                  permissionDenied, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:41
\* words: Deny a missing UI, read-role request, mismatched session, unsafe edit or malformed allow-once option.
DenyInvalidPermission(r) ==
  /\ r \in PermissionIds
  /\ phase = "prompting"
  /\ admissionOpen
  /\ ~aborted
  /\ pending = NoPermission
  /\ r \notin requested
  /\ (role # "write" \/ requestInput[r] # "safeWriteOnce")
  /\ requested' = requested \cup {r}
  /\ deniedRequests' = deniedRequests \cup {r}
  /\ permissionDenied' = TRUE
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  eligible, approved, allowed, cancelledRequests,
                  pending, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:245
\* words: A competing permission request while another confirmation is pending is denied, never queued for later approval.
DenyConcurrentPermission(r) ==
  /\ r \in PermissionIds
  /\ phase = "prompting"
  /\ admissionOpen
  /\ ~aborted
  /\ pending # NoPermission
  /\ r \notin requested
  /\ requested' = requested \cup {r}
  /\ deniedRequests' = deniedRequests \cup {r}
  /\ permissionDenied' = TRUE
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  eligible, approved, allowed, cancelledRequests,
                  pending, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:58
\* words: Only an affirmative operator decision for the pending safe write grants that request once.
AllowOnce(r) ==
  /\ r \in PermissionIds
  /\ pending = r
  /\ r \in eligible
  /\ role = "write"
  /\ requestInput[r] = "safeWriteOnce"
  /\ admissionOpen
  /\ ~aborted
  /\ approved' = approved \cup {r}
  /\ allowed' = allowed \cup {r}
  /\ pending' = NoPermission
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, deniedRequests, cancelledRequests,
                  permissionDenied, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:63
\* words: A declined confirmation or a failed permission check records denial and never grants access.
DenyOnce(r) ==
  /\ r \in PermissionIds
  /\ pending = r
  /\ r \in requested
  /\ pending' = NoPermission
  /\ deniedRequests' = deniedRequests \cup {r}
  /\ permissionDenied' = TRUE
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, cancelledRequests,
                  admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:266
\* words: Stop aborts the prompt, closes permission admission and cancels any pending request.
StopRun ==
  /\ report = "none"
  /\ ~aborted
  /\ exitState \in {"alive", "eofWait", "termWait", "killWait", "exited"}
  /\ phase' = "failed"
  /\ aborted' = TRUE
  /\ admissionOpen' = FALSE
  /\ cancelledRequests' = IF pending = NoPermission THEN cancelledRequests ELSE cancelledRequests \cup {pending}
  /\ permissionDenied' = (permissionDenied \/ (pending # NoPermission /\ phase = "prompting"))
  /\ pending' = NoPermission
  /\ UNCHANGED <<harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests,
                  answer, reason, exitState, exitWindows, cleanupDone, report, successCount>>

\* words: A turn can yield a report only when it has one complete answer or a permission denial with an allowed blocked end reason.
Reportable(r) ==
  /\ pending = NoPermission
  /\ (permissionDenied => r \in BlockedReasons)
  /\ (~permissionDenied => r = "end_turn" /\ answer)

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:280
\* words: Accept one end-turn frame, or a blocked/cancelled/refusal end after a permission denial; all other endings fail closed.
FinishPrompt(r) ==
  /\ phase = "prompting"
  /\ r \in PromptReasons
  /\ ~aborted
  /\ phase' = IF Reportable(r) THEN "turn-ready" ELSE "failed"
  /\ reason' = r
  /\ admissionOpen' = FALSE
  /\ aborted' = ~Reportable(r)
  /\ cancelledRequests' = IF Reportable(r) \/ pending = NoPermission THEN cancelledRequests ELSE cancelledRequests \cup {pending}
  /\ pending' = IF Reportable(r) THEN pending ELSE NoPermission
  /\ UNCHANGED <<harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests,
                  permissionDenied, answer, exitState, exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:272
\* words: Cleanup begins only after a report candidate, a failed turn or cancellation; the child remains owned until exit is verified.
BeginCleanup ==
  /\ (phase \in {"turn-ready", "failed"} \/ aborted)
  /\ exitState = "alive"
  /\ exitState' = "eofWait"
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:200
\* words: Process-group exit may be confirmed during EOF, TERM or KILL wait.
ConfirmProcessExit ==
  /\ exitState \in WaitStates
  /\ exitState' = "exited"
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitWindows, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:203
\* words: Each 350 ms timeout advances EOF to TERM to KILL; a third timeout fails closed as unverified.
ExitTimeout ==
  /\ exitState \in WaitStates
  /\ exitWindows < 3
  /\ exitState' = CASE exitState = "eofWait" -> "termWait"
                   [] exitState = "termWait" -> "killWait"
                   [] OTHER -> "unverified"
  /\ exitWindows' = exitWindows + 1
  /\ IF exitState = "killWait"
     THEN /\ phase' = "failed"
          /\ aborted' = TRUE
          /\ admissionOpen' = FALSE
          /\ cancelledRequests' = IF pending = NoPermission THEN cancelledRequests ELSE cancelledRequests \cup {pending}
          /\ pending' = NoPermission
     ELSE /\ UNCHANGED <<phase, aborted, admissionOpen, cancelledRequests, pending>>
  /\ UNCHANGED <<harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests,
                  permissionDenied, answer, reason, cleanupDone, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:212
\* words: Remove scratch state only after the process group is confirmed exited; failure to verify exit never reaches this step.
RemoveScratch ==
  /\ exitState = "exited"
  /\ ~cleanupDone
  /\ cleanupDone' = TRUE
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, report, successCount>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:288
\* words: Publish successful output once, only for the verified expected-config end turn after cleanup and without denial or cancellation.
PublishSuccess ==
  /\ phase = "turn-ready"
  /\ config = "exact"
  /\ promptCount = 1
  /\ reason = "end_turn"
  /\ answer
  /\ ~permissionDenied
  /\ pending = NoPermission
  /\ ~aborted
  /\ exitState = "exited"
  /\ cleanupDone
  /\ report = "none"
  /\ successCount = 0
  /\ report' = "succeeded"
  /\ successCount' = 1
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone>>

\* code: ../pi-extended-teams/extensions/agents/agy-acp.ts:288
\* words: A permission denial can publish only the blocked result after verified cleanup, never a successful report.
PublishBlocked ==
  /\ phase = "turn-ready"
  /\ permissionDenied
  /\ reason \in BlockedReasons
  /\ pending = NoPermission
  /\ ~aborted
  /\ exitState = "exited"
  /\ cleanupDone
  /\ report = "none"
  /\ successCount = 0
  /\ report' = "blocked"
  /\ UNCHANGED <<phase, harness, config, promptCount, role, requestInput,
                  requested, eligible, approved, allowed, deniedRequests, cancelledRequests,
                  pending, permissionDenied, admissionOpen, aborted, answer, reason,
                  exitState, exitWindows, cleanupDone, successCount>>

\* words: The lifecycle admits one native launch, one prompt and one final report, with only the bounded cleanup progress.
Next ==
  \/ StartNative
  \/ SetConfig
  \/ PromptOnce
  \/ AnswerChunk
  \/ \E r \in PermissionIds : AskSafePermission(r)
  \/ \E r \in PermissionIds : DenyInvalidPermission(r)
  \/ \E r \in PermissionIds : DenyConcurrentPermission(r)
  \/ \E r \in PermissionIds : AllowOnce(r)
  \/ \E r \in PermissionIds : DenyOnce(r)
  \/ StopRun
  \/ \E r \in PromptReasons : FinishPrompt(r)
  \/ BeginCleanup
  \/ ConfirmProcessExit
  \/ ExitTimeout
  \/ RemoveScratch
  \/ PublishSuccess
  \/ PublishBlocked

\* words: A run starts once and takes bounded native lifecycle steps, while the real cleanup timer advances without indefinite waiting.
Spec == Init /\ [][Next]_vars /\ WF_vars(ExitTimeout)

\* words: No permission grant exists without a safe, requested write and an explicit affirmative decision.
GrantSound == \A r \in allowed : r \in eligible /\ r \in approved /\ r \in requested
\* words: Admission is open only while the native prompt is live and has not been aborted.
AdmissionSafe == admissionOpen => phase = "prompting" /\ ~aborted
\* words: A pending permission can exist only during the live prompt.
PendingSafe == pending # NoPermission => admissionOpen /\ phase = "prompting" /\ ~aborted
\* words: The sole ACP prompt is never sent until the model, effort and mode all match the requested binding.
ConfigBeforePrompt == promptCount = 0 \/ config = "exact"
\* words: Any denial permanently prevents a successful report in this run.
DenialBlocksSuccess == permissionDenied => report # "succeeded"
\* words: A report requires one verified end frame, a confirmed process exit and scratch cleanup.
ReportAfterCleanup == report # "none" => promptCount = 1 /\ config = "exact" /\ exitState = "exited" /\ cleanupDone /\ ~aborted /\ pending = NoPermission
\* words: Success is published at most once and only after a complete, non-denied native turn.
OnceOnlySuccess == successCount \in 0..1 /\ (successCount = 1 <=> report = "succeeded")
\* words: EOF, TERM and KILL each have one bounded wait; a third timeout is unverified and cannot publish.
ExitBound ==
  /\ exitWindows \in 0..3
  /\ (exitState \in {"notStarted", "alive", "eofWait"} => exitWindows = 0)
  /\ (exitState = "termWait" => exitWindows = 1)
  /\ (exitState = "killWait" => exitWindows = 2)
  /\ (exitState = "unverified" => exitWindows = 3)
  /\ (exitState = "exited" => exitWindows \in 0..2)
\* words: Cleanup can finish only after the controller observed the process group exit.
CleanupAfterExit == cleanupDone => exitState = "exited"
\* words: This controller models only the native harness; it has no failure or stop fallback transition.
NativeOnly == harness = "native"

\* words: Confirmations refer only to submitted requests, and only a prompted turn can publish.
HistorySafe == /\ eligible \subseteq requested
               /\ (phase \in {"prompting", "turn-ready"} => promptCount = 1)
               /\ (report # "none" => phase = "turn-ready")

\* words: The inductive safety property carried by every transition.
Inv == TypeOK /\ GrantSound /\ AdmissionSafe /\ PendingSafe /\ ConfigBeforePrompt /\ DenialBlocksSuccess /\ ReportAfterCleanup /\ OnceOnlySuccess /\ ExitBound /\ CleanupAfterExit /\ NativeOnly /\ HistorySafe

\* words: The initial state satisfies every lifecycle invariant.
LEMMA InitHolds == Init => Inv
  BY SMT, ConstantsOK DEF Init, Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, HistorySafe, Phases, ExitStates, PromptReasons, BlockedReasons

\* words: Every native request, permission, cancellation, timeout and publication step preserves the invariant.
LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> USE SMT, ConstantsOK DEF HistorySafe, Phases, ExitStates, PromptReasons, BlockedReasons, WaitStates
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE StartNative
  BY <1>1 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, StartNative
<1>2. CASE SetConfig
  BY <1>2 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, SetConfig
<1>3. CASE PromptOnce
  BY <1>3 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, PromptOnce
<1>4. CASE AnswerChunk
  BY <1>4 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, AnswerChunk
<1>5. ASSUME NEW r \in PermissionIds, AskSafePermission(r) PROVE Inv'
  BY <1>5, ConstantsOK DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, AskSafePermission
<1>6. ASSUME NEW r \in PermissionIds, DenyInvalidPermission(r) PROVE Inv'
  BY <1>6 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, DenyInvalidPermission
<1>7. ASSUME NEW r \in PermissionIds, DenyConcurrentPermission(r) PROVE Inv'
  BY <1>7 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, DenyConcurrentPermission
<1>8. ASSUME NEW r \in PermissionIds, AllowOnce(r) PROVE Inv'
  BY <1>8 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, AllowOnce
<1>9. ASSUME NEW r \in PermissionIds, DenyOnce(r) PROVE Inv'
  BY <1>9 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, DenyOnce
<1>10. CASE StopRun
  BY <1>10 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, StopRun
<1>11. ASSUME NEW r \in PromptReasons, FinishPrompt(r) PROVE Inv'
  BY <1>11 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, FinishPrompt, Reportable, BlockedReasons
<1>12. CASE BeginCleanup
  BY <1>12 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, BeginCleanup
<1>13. CASE ConfirmProcessExit
  BY <1>13 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, ConfirmProcessExit, WaitStates
<1>14. CASE ExitTimeout
  BY <1>14 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, ExitTimeout, WaitStates
<1>15. CASE RemoveScratch
  BY <1>15 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, RemoveScratch
<1>16. CASE PublishSuccess
  BY <1>16 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, PublishSuccess
<1>17. CASE PublishBlocked
  BY <1>17 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, PublishBlocked
<1>18. CASE UNCHANGED vars
  BY <1>18 DEF Inv, TypeOK, GrantSound, AdmissionSafe, PendingSafe, ConfigBeforePrompt, DenialBlocksSuccess, ReportAfterCleanup, OnceOnlySuccess, ExitBound, CleanupAfterExit, NativeOnly, vars
<1>19. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18 DEF Next

\* words: Every native run keeps the safety invariant through all transitions and stuttering.
THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

\* words: Each owned process wait reaches a verified exit or the bounded unverified failure after at most three timer expirations.
ExitSettles == exitState \in WaitStates ~> exitState \in {"exited", "unverified"}
=============================================================================
