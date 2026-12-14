---- MODULE ThemeCleanupReceipt ----
\* models: host/src/appearance-session.ts, host/src/host.ts
\* words: An admitted theme operation reports completion only after a confirmed save, successful child completion and confirmed cleanup.
EXTENDS TLAPS

\* This model starts after admission. It does not model authority, the child
\* protocol or timer ordering; it models the results that settle the receipt.

\* words: Track the receipt, the operation's active and closed flags, and whether the save threw; sawCancel is only for coverage.
VARIABLES status, cleanup, active, outcome, uncertain, closed, sawCancel
\* words: This tuple contains every field an action can change.
vars == <<status, cleanup, active, outcome, uncertain, closed, sawCancel>>
\* words: There is no active operation or outstanding cleanup.
Init == /\ status = "none" /\ cleanup = "confirmed" /\ active = FALSE
        /\ outcome = "none" /\ uncertain = FALSE /\ closed = FALSE /\ sawCancel = FALSE
\* words: Each modeled receipt field has one of its bounded values.
TypeOK == /\ status \in {"none", "running", "completed", "failed", "unknown"}
          /\ cleanup \in {"pending", "confirmed", "unknown"}
          /\ outcome \in {"none", "saved", "error"}
          /\ active \in BOOLEAN /\ uncertain \in BOOLEAN /\ closed \in BOOLEAN /\ sawCancel \in BOOLEAN

\* code: host/src/appearance-session.ts:118
\* words: A new admitted operation publishes a running receipt with pending cleanup and resets its save outcome.
Start == /\ ~closed /\ cleanup = "confirmed"
         /\ status' = "running" /\ cleanup' = "pending" /\ active' = TRUE
         /\ outcome' = "none" /\ uncertain' = FALSE /\ UNCHANGED <<closed, sawCancel>>
\* code: host/src/appearance-session.ts:111
\* words: If the write throws, the save remains uncertain even if the child later fails or is cancelled.
SaveUncertain == /\ status = "running" /\ active /\ ~uncertain
                 /\ uncertain' = TRUE /\ UNCHANGED <<status, cleanup, active, outcome, closed, sawCancel>>
\* code: host/src/appearance-session.ts:133
\* words: The child completed and the host has a confirmed save ID.
ChildSaved == /\ status = "running" /\ active /\ ~uncertain
              /\ outcome' = "saved" /\ active' = FALSE
              /\ UNCHANGED <<status, cleanup, uncertain, closed, sawCancel>>
\* code: host/src/appearance-session.ts:137
\* words: The child failed or did not complete with a confirmed save ID.
ChildError == /\ status = "running" /\ active
              /\ outcome' = "error" /\ active' = FALSE
              /\ UNCHANGED <<status, cleanup, uncertain, closed, sawCancel>>
\* code: host/src/appearance-session.ts:122
\* words: Deadline cancellation stops the active operation without clearing the uncertain-save flag.
Cancel == /\ active /\ active' = FALSE /\ outcome' = "error" /\ sawCancel' = TRUE
          /\ UNCHANGED <<status, cleanup, uncertain, closed>>
\* code: host/src/appearance-session.ts:143
\* words: Confirmed cleanup lets the save and child result decide the final receipt.
CleanupConfirmed == /\ status = "running" /\ ~active /\ cleanup' = "confirmed"
                    /\ status' = IF uncertain THEN "unknown" ELSE IF outcome = "saved" THEN "completed" ELSE "failed"
                    /\ UNCHANGED <<active, outcome, uncertain, closed, sawCancel>>
\* code: host/src/appearance-session.ts:145
\* words: Cleanup that cannot be confirmed forces an unknown final receipt even after a successful child and save.
CleanupUnknown == /\ status = "running" /\ ~active /\ cleanup' = "unknown" /\ status' = "unknown"
                  /\ UNCHANGED <<active, outcome, uncertain, closed, sawCancel>>
\* code: host/src/appearance-session.ts:163
\* code: host/src/host.ts:2663
\* words: Shutdown closes admission and cancels an active operation, preserving any uncertainty about the save.
Close == /\ ~closed /\ closed' = TRUE /\ active' = FALSE
         /\ outcome' = IF active THEN "error" ELSE outcome
         /\ UNCHANGED <<status, cleanup, uncertain, sawCancel>>
\* words: One receipt event may happen at a time.
Next == Start \/ SaveUncertain \/ ChildSaved \/ ChildError \/ Cancel \/ CleanupConfirmed \/ CleanupUnknown \/ Close
\* words: Start with no receipt, then take a receipt event or leave the state unchanged.
Spec == Init /\ [][Next]_vars

\* words: Active authority belongs to a running operation with cleanup still pending.
ActiveIsRunning == active => status = "running" /\ cleanup = "pending"
\* words: A completed receipt requires both a confirmed save with successful child completion and confirmed cleanup.
CompletedConfirmed == status = "completed" => cleanup = "confirmed" /\ outcome = "saved"
\* words: Unknown cleanup must be reported as unknown, not as a running or completed operation.
UnknownCleanupIsUnknown == cleanup = "unknown" => status = "unknown" /\ ~active
\* words: After cleanup settles the receipt, a save that threw cannot be reported as completed or merely failed.
UnknownSaveIsUnknown == uncertain /\ status # "running" => status = "unknown"
\* words: The inductive safety condition combines the receipt rules and their supporting type and active-state rules.
Inv == TypeOK /\ ActiveIsRunning /\ CompletedConfirmed /\ UnknownCleanupIsUnknown /\ UnknownSaveIsUnknown

\* words: With no receipt, all safety rules hold initially.
THEOREM Initial == Init => Inv
BY DEF Init, Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown

\* words: Each modeled event and each unchanged step preserves the receipt rules.
THEOREM Preserve == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, Start PROVE Inv'
  BY <1>1 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, Start
<1>2. ASSUME Inv, SaveUncertain PROVE Inv'
  BY <1>2 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, SaveUncertain
<1>3. ASSUME Inv, ChildSaved PROVE Inv'
  BY <1>3 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, ChildSaved
<1>4. ASSUME Inv, ChildError PROVE Inv'
  BY <1>4 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, ChildError
<1>5. ASSUME Inv, Cancel PROVE Inv'
  BY <1>5 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, Cancel
<1>6. ASSUME Inv, CleanupConfirmed PROVE Inv'
  BY <1>6 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, CleanupConfirmed
<1>7. ASSUME Inv, CleanupUnknown PROVE Inv'
  BY <1>7 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, CleanupUnknown
<1>8. ASSUME Inv, Close PROVE Inv'
  BY <1>8 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, Close
<1>9. ASSUME Inv, UNCHANGED vars PROVE Inv'
  BY <1>9 DEF Inv, TypeOK, ActiveIsRunning, CompletedConfirmed, UnknownCleanupIsUnknown, UnknownSaveIsUnknown, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Next

\* words: The receipt rules hold at every step of the modeled lifecycle.
THEOREM Safety == Spec => []Inv
BY PTL, Initial, Preserve DEF Spec
====
