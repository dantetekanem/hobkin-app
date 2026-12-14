---- MODULE HomeRestoreOwner ----
\* models: host/src/owner.ts, host/src/host.ts, host/src/backup.ts
\* words: A restore fences new opens, waits for any pending open, and detaches the app before replacing records; a successful restore leaves a restart required.
EXTENDS TLAPS
\* This models a single owner and ordinary startup, not lock retries or manual restart.
\* Replace represents successful completion under the store lock, not each rename.
\* Incomplete rollback (a remaining .replaced directory) and errors after the swap are outside this model.

\* words: Mutable fields recorded by the home owner model.
VARIABLES opening, app, restoring, closed, stage, replaced, history
\* words: The complete home owner state; leaving this tuple unchanged is a stuttering step.
vars == <<opening, app, restoring, closed, stage, replaced, history>>
\* words: The open host starts with no app, opening, or restore.
Init == /\ opening = FALSE /\ app = FALSE /\ restoring = FALSE /\ closed = FALSE
        /\ stage = "idle" /\ replaced = FALSE /\ history = {}
\* words: Each field has one of the bounded values represented here.
TypeOK == /\ opening \in BOOLEAN /\ app \in BOOLEAN /\ restoring \in BOOLEAN /\ closed \in BOOLEAN
          /\ stage \in {"idle", "waiting", "detached", "done"} /\ replaced \in BOOLEAN
          /\ history \subseteq {"start-failed", "restore-refused", "restore-failed", "close", "close-app"}

\* code: host/src/owner.ts:400
\* words: Start opening only while the host is available and lacks a runtime.
Start == /\ ~closed /\ ~restoring /\ ~app /\ ~opening /\ opening' = TRUE
         /\ UNCHANGED <<app, restoring, closed, stage, replaced, history>>
\* code: host/src/owner.ts:443
\* words: Settle a successful opening, installing the app only if the host is not closing.
Opened == /\ opening /\ opening' = FALSE /\ app' = (~closed)
          /\ UNCHANGED <<restoring, closed, stage, replaced, history>>
\* code: host/src/owner.ts:450
\* words: Opening can fail without installing an app.
OpenFailed == /\ opening /\ opening' = FALSE /\ history' = history \cup {"start-failed"}
              /\ UNCHANGED <<app, restoring, closed, stage, replaced>>
\* code: host/src/owner.ts:725
\* words: A restore fences new opens before waiting for the existing one.
RequestRestore == /\ ~restoring /\ ~closed /\ restoring' = TRUE /\ stage' = "waiting"
                  /\ UNCHANGED <<opening, app, closed, replaced, history>>
\* code: host/src/owner.ts:730
\* words: A pre-replacement refusal releases the restore fence in the recoverable case.
Refuse == /\ stage = "waiting" /\ ~opening /\ restoring' = FALSE /\ stage' = "idle"
          /\ history' = history \cup {"restore-refused"} /\ UNCHANGED <<opening, app, closed, replaced>>
\* code: host/src/owner.ts:737
\* words: Detach any installed runtime before replacing its records.
Detach == /\ stage = "waiting" /\ ~opening /\ ~closed /\ app' = FALSE /\ stage' = "detached"
          /\ UNCHANGED <<opening, restoring, closed, replaced, history>>
\* code: host/src/owner.ts:741
\* words: Complete replacement after closing the live store or locking the inactive one.
Replace == /\ stage = "detached" /\ ~closed /\ replaced' = TRUE /\ stage' = "done"
           /\ UNCHANGED <<opening, app, restoring, closed, history>>
\* code: host/src/owner.ts:758
\* words: A recoverable failure with no remaining replacement releases the restore fence.
RestoreFailed == /\ stage = "detached" /\ ~replaced /\ stage' = "idle" /\ restoring' = FALSE
                 /\ history' = history \cup {"restore-failed"} /\ UNCHANGED <<opening, app, closed, replaced>>
\* code: host/src/owner.ts:769
\* words: Host shutdown prevents admission of further opening and restore requests.
Close == /\ ~closed /\ closed' = TRUE /\ history' = history \cup {"close"}
         /\ UNCHANGED <<opening, app, restoring, stage, replaced>>
\* code: host/src/owner.ts:771
\* words: After a pending opening settles, detach the app being closed.
CloseApp == /\ closed /\ ~opening /\ app /\ app' = FALSE
            /\ history' = history \cup {"close-app"}
            /\ UNCHANGED <<opening, restoring, closed, stage, replaced>>

\* words: One event from the home owner lifecycle may advance the state.
Next == Start \/ Opened \/ OpenFailed \/ RequestRestore \/ Refuse \/ Detach \/ Replace \/ RestoreFailed \/ Close \/ CloseApp
\* words: Start at Init and allow only modeled events or unchanged state.
Spec == Init /\ [][Next]_vars
\* words: No app can be installed or opening during or after replacement.
NoInstalledAppDuringReplacement == stage \in {"detached", "done"} => ~app /\ ~opening
\* words: A successful replacement keeps this owner fenced without an installed app.
ReplacementNeedsRestart == replaced => restoring /\ ~app
\* words: Active restore stages retain their fence, and a completed replacement is in the done stage.
RestoreStageFence == /\ (stage # "idle" => restoring)
                     /\ (replaced => stage = "done")
\* words: Restore safety and the state facts that make it survive every step.
Safety == TypeOK /\ RestoreStageFence /\ NoInstalledAppDuringReplacement /\ ReplacementNeedsRestart

THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart

THEOREM StepSafety == Safety /\ [Next]_vars => Safety'
<1>1. ASSUME Safety, Start PROVE Safety'
  BY <1>1 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, Start
<1>2. ASSUME Safety, Opened PROVE Safety'
  BY <1>2 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, Opened
<1>3. ASSUME Safety, OpenFailed PROVE Safety'
  BY <1>3 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, OpenFailed
<1>4. ASSUME Safety, RequestRestore PROVE Safety'
  BY <1>4 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, RequestRestore
<1>5. ASSUME Safety, Refuse PROVE Safety'
  BY <1>5 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, Refuse
<1>6. ASSUME Safety, Detach PROVE Safety'
  BY <1>6 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, Detach
<1>7. ASSUME Safety, Replace PROVE Safety'
  BY <1>7 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, Replace
<1>8. ASSUME Safety, RestoreFailed PROVE Safety'
  BY <1>8 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, RestoreFailed
<1>9. ASSUME Safety, Close PROVE Safety'
  BY <1>9 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, Close
<1>10. ASSUME Safety, CloseApp PROVE Safety'
  BY <1>10 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, CloseApp
<1>11. ASSUME Safety, UNCHANGED vars PROVE Safety'
  BY <1>11 DEF Safety, TypeOK, RestoreStageFence, NoInstalledAppDuringReplacement, ReplacementNeedsRestart, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11 DEF Next

THEOREM AlwaysSafe == Spec => []Safety
BY PTL, InitialSafety, StepSafety DEF Spec
====
