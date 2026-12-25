---- MODULE SwarmRestore ----
\* models: packages/hobkin/src/cli/swarm-restore.mjs
\* models: integrations/conference-room/swarm-proposals.ts
\* models: integrations/conference-room/coordinator.ts
\* words: Swarm conference proposals require verified restorable sessions, forbid double restoration, and never launch a room with missing sessions.
EXTENDS Naturals, TLAPS

\* Abstract one swarm proposal lifecycle with live session files on disk that can
\* vanish before approval, an atomic approval claim, saved restored IDs across a
\* room-creation retry, and an explicit dismiss path.
VARIABLES status, sessionsValid, restored, restoredCount, roomCreated, bad
vars == <<status, sessionsValid, restored, restoredCount, roomCreated, bad>>

Init == /\ status = "none" /\ sessionsValid = TRUE /\ restored = FALSE
        /\ restoredCount = 0 /\ roomCreated = FALSE /\ bad = FALSE

\* Proposing requires all selected subagent sessions to be verified restorable on disk.
\* code: integrations/conference-room/coordinator.ts:173
Propose == /\ status = "none" /\ sessionsValid
           /\ status' = "pending"
           /\ UNCHANGED <<sessionsValid, restored, restoredCount, roomCreated, bad>>

\* A subagent session file can disappear on disk at any time before restoration.
\* code: packages/hobkin/src/cli/swarm-restore.mjs:1
SessionLost == /\ sessionsValid /\ ~restored /\ sessionsValid' = FALSE
               /\ UNCHANGED <<status, restored, restoredCount, roomCreated, bad>>

\* Atomic approval claim blocks concurrent approvals and dismisses.
\* code: integrations/conference-room/coordinator.ts:217
StartApprove == /\ status = "pending" /\ status' = "approving"
                /\ UNCHANGED <<sessionsValid, restored, restoredCount, roomCreated, bad>>

\* Re-checking sessions on approval fails cleanly without restoring if any vanished.
\* code: integrations/conference-room/coordinator.ts:217
ApproveFailMissing == /\ status = "approving" /\ ~restored /\ ~sessionsValid
                      /\ status' = "pending"
                      /\ UNCHANGED <<sessionsValid, restored, restoredCount, roomCreated, bad>>

\* Restoration runs at most once, only when sessions are verified valid on disk.
\* code: integrations/conference-room/coordinator.ts:217
ApproveRestore == /\ status = "approving" /\ ~restored /\ sessionsValid
                  /\ restored' = TRUE /\ restoredCount' = restoredCount + 1
                  /\ bad' = (bad \/ restoredCount > 0 \/ ~sessionsValid)
                  /\ UNCHANGED <<status, sessionsValid, roomCreated>>

\* Once restored, opening the room marks the proposal approved; retries reuse saved restored agents.
\* code: integrations/conference-room/coordinator.ts:229
OpenRoom == /\ status = "approving" /\ restored /\ ~roomCreated
            /\ status' = "approved" /\ roomCreated' = TRUE
            /\ UNCHANGED <<sessionsValid, restored, restoredCount, bad>>

\* If room creation fails after restore, the proposal returns to pending with saved restored agents.
\* code: integrations/conference-room/coordinator.ts:217
OpenRoomFail == /\ status = "approving" /\ restored /\ ~roomCreated
                /\ status' = "pending"
                /\ UNCHANGED <<sessionsValid, restored, restoredCount, roomCreated, bad>>

\* Dismiss is only permitted while pending (never during approval or after approval).
\* code: integrations/conference-room/coordinator.ts:256
Dismiss == /\ status = "pending" /\ ~restored
           /\ status' = "dismissed"
           /\ UNCHANGED <<sessionsValid, restored, restoredCount, roomCreated, bad>>

Next == Propose \/ SessionLost \/ StartApprove \/ ApproveFailMissing
        \/ ApproveRestore \/ OpenRoom \/ OpenRoomFail \/ Dismiss

Spec == Init /\ [][Next]_vars

TypeOK == /\ status \in {"none", "pending", "approving", "approved", "dismissed"}
          /\ sessionsValid \in BOOLEAN /\ restored \in BOOLEAN
          /\ restoredCount \in 0..1 /\ roomCreated \in BOOLEAN /\ bad \in BOOLEAN

Safety == /\ ~bad
          /\ restoredCount = IF restored THEN 1 ELSE 0
          /\ (restored => sessionsValid /\ status \in {"pending", "approving", "approved"})
          /\ (roomCreated <=> status = "approved")
          /\ (roomCreated => restored /\ sessionsValid)
          /\ (status = "dismissed" => ~restored /\ ~roomCreated)

Inv == TypeOK /\ Safety

THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Safety
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Propose => Inv' BY SMT DEF Inv, TypeOK, Safety, Propose
  <2>2. Inv /\ SessionLost => Inv' BY SMT DEF Inv, TypeOK, Safety, SessionLost
  <2>3. Inv /\ StartApprove => Inv' BY SMT DEF Inv, TypeOK, Safety, StartApprove
  <2>4. Inv /\ ApproveFailMissing => Inv' BY SMT DEF Inv, TypeOK, Safety, ApproveFailMissing
  <2>5. Inv /\ ApproveRestore => Inv' BY SMT DEF Inv, TypeOK, Safety, ApproveRestore
  <2>6. Inv /\ OpenRoom => Inv' BY SMT DEF Inv, TypeOK, Safety, OpenRoom
  <2>7. Inv /\ OpenRoomFail => Inv' BY SMT DEF Inv, TypeOK, Safety, OpenRoomFail
  <2>8. Inv /\ Dismiss => Inv' BY SMT DEF Inv, TypeOK, Safety, Dismiss
  <2>9. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Safety
  <2>10. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
