---- MODULE BackupExclusive ----
\* models: host/src/backup.ts, host/src/host.ts
\* words: Manual and automatic backups share one operation slot with restores; shutdown cancels scheduling without interrupting the slot owner.
EXTENDS TLAPS

\* This starts with an enabled schedule after host startup and models accepted requests before shutdown.
\* Busy timer retries leave the slot and armed status unchanged; retry times, configuration and external restore guards are abstracted away.
\* words: Mutable fields recorded by the backup coordinator model.
VARIABLES working, closed, timer, safety, history
\* words: The complete backup coordinator state; leaving this tuple unchanged is a stuttering step.
vars == <<working, closed, timer, safety, history>>
\* words: The slot is free and an automatic run is scheduled.
Init == /\ working = "idle" /\ closed = FALSE /\ timer = TRUE /\ safety = FALSE /\ history = {}
\* words: Each backup coordinator field has one of the bounded values represented here.
TypeOK == /\ working \in {"idle", "manual", "automatic", "restore"}
          /\ closed \in BOOLEAN /\ timer \in BOOLEAN /\ safety \in BOOLEAN
          /\ history \subseteq {"manual", "automatic", "restore", "closed", "failed"}
\* code: host/src/backup.ts:839
\* words: A manual request claims the free backup slot.
Manual == /\ ~closed /\ working = "idle" /\ working' = "manual" /\ UNCHANGED <<closed, timer, safety, history>>
\* code: host/src/backup.ts:927
\* words: The timer hands its turn to an automatic backup.
Tick == /\ timer /\ working = "idle" /\ working' = "automatic" /\ timer' = FALSE /\ UNCHANGED <<closed, safety, history>>
\* code: host/src/backup.ts:876
\* words: An accepted restore claims the free slot.
Restore == /\ ~closed /\ working = "idle" /\ working' = "restore" /\ UNCHANGED <<closed, timer, safety, history>>
\* code: host/src/backup.ts:883
\* words: The pre-replacement copy completes inside the restore.
SafetyCopy == /\ working = "restore" /\ safety' = TRUE /\ UNCHANGED <<working, closed, timer, history>>
\* code: host/src/backup.ts:904
\* words: Release the slot after success and schedule again unless closed.
Finish == /\ working # "idle" /\ (working # "restore" \/ safety)
          /\ history' = history \cup {working} /\ working' = "idle" /\ safety' = FALSE /\ timer' = (~closed) /\ UNCHANGED closed
\* code: host/src/backup.ts:900
\* words: Release a failed operation; an automatic failure can schedule a retry.
Fail == /\ working # "idle" /\ history' = history \cup {"failed"} /\ working' = "idle" /\ safety' = FALSE
        /\ timer' = (IF working = "automatic" THEN ~closed ELSE timer) /\ UNCHANGED closed
\* code: host/src/backup.ts:818
\* words: Closing the coordinator cancels the outstanding timer.
Close == /\ ~closed /\ closed' = TRUE /\ timer' = FALSE /\ history' = history \cup {"closed"} /\ UNCHANGED <<working, safety>>
\* words: One event from the backup coordinator lifecycle may advance the state.
Next == Manual \/ Tick \/ Restore \/ SafetyCopy \/ Finish \/ Fail \/ Close
\* words: Start in the initial backup coordinator state, then take only modeled events or leave the state unchanged.
Spec == Init /\ [][Next]_vars
\* words: Shutdown leaves no future timer armed.
NoScheduleAfterClose == closed => ~timer
\* words: A completed safety copy belongs to the restore still holding the slot.
SafetyOwnedByRestore == safety => working = "restore"
\* words: All three safety rules hold together.
Inv == TypeOK /\ NoScheduleAfterClose /\ SafetyOwnedByRestore

\* words: The initial coordinator obeys the safety rules.
THEOREM InitialSafety == Init => Inv
BY SMT DEF Init, Inv, TypeOK, NoScheduleAfterClose, SafetyOwnedByRestore

\* words: Every coordinator action, including stuttering, preserves all three rules.
THEOREM StepSafety == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, Next, Manual, Tick, Restore, SafetyCopy, Finish, Fail, Close,
           vars, TypeOK, NoScheduleAfterClose, SafetyOwnedByRestore

\* words: All modeled runs obey the safety rules.
THEOREM AlwaysSafe == Spec => []Inv
BY PTL, InitialSafety, StepSafety DEF Spec
====
