---- MODULE McpCheckOwnership ----
\* models: host/src/integrations.ts, host/src/host.ts
\* words: One configured MCP server and successive check controllers, with ordinary enable/disable and configuration re-read. Focus on status publication and finalizer ownership, not tool or connection behavior.
EXTENDS Naturals, Sequences
\* words: Mutable fields recorded by the integration status check model.
VARIABLES config, enabled, closed, active, requests, status, history
\* words: The complete integration status check state; leaving this tuple unchanged is a stuttering step.
vars == <<config, enabled, closed, active, requests, status, history>>
\* words: An enabled configuration is connecting before any check has claimed it.
Init == /\ config = 1 /\ enabled = TRUE /\ closed = FALSE /\ active = 0 /\ requests = <<>>
        /\ status = "connecting" /\ history = {}
\* words: Each checked integration status field has one of the bounded values represented here.
TypeOK == /\ config \in 1..3 /\ enabled \in BOOLEAN /\ closed \in BOOLEAN /\ active \in 0..2
          /\ status \in {"off", "connecting", "connected", "failed"} /\ history \subseteq {"stale", "finished", "off"}
\* code: host/src/integrations.ts:408
\* words: A fresh controller supersedes the previous check for this server.
Begin == /\ enabled /\ ~closed /\ Len(requests) < 2 /\ requests' = Append(requests, config)
         /\ active' = Len(requests') /\ UNCHANGED <<config, enabled, closed, status, history>>
\* code: host/src/integrations.ts:382
\* words: Reading a changed configuration with the same enabled setting resets its displayed status.
Read == /\ config < 3 /\ config' = config + 1 /\ status' = (IF enabled THEN "connecting" ELSE "off")
        /\ UNCHANGED <<enabled, closed, active, requests, history>>
\* code: host/src/integrations.ts:294
\* words: Turning the server off through the Integrations action clears its controller and sets its state to off.
Off == /\ enabled /\ enabled' = FALSE /\ active' = 0 /\ status' = "off" /\ history' = history \cup {"off"}
       /\ UNCHANGED <<config, closed, requests>>
\* code: host/src/integrations.ts:302
\* words: Enabling the server displays a check in progress.
On == /\ ~enabled /\ enabled' = TRUE /\ status' = "connecting" /\ UNCHANGED <<config, closed, active, requests, history>>
\* code: host/src/integrations.ts:417
\* words: Publish progress or a result for the current configuration and controller.
Result == \E i \in 1..Len(requests), s \in {"connecting", "connected", "failed"} :
            /\ i = active /\ ~closed /\ requests[i] = config /\ status' = s
            /\ UNCHANGED <<config, enabled, closed, active, requests, history>>
\* code: host/src/integrations.ts:424
\* words: Only the active controller may release its own slot.
Finish == \E i \in 1..Len(requests) :
            /\ i = active /\ active' = 0 /\ history' = history \cup {"finished"}
            /\ UNCHANGED <<config, enabled, closed, requests, status>>
\* code: host/src/integrations.ts:414
\* words: A superseded, closed, or reconfigured check cannot publish its result.
Stale == \E i \in 1..Len(requests) :
           /\ (i # active \/ closed \/ requests[i] # config) /\ history' = history \cup {"stale"}
           /\ UNCHANGED <<config, enabled, closed, active, requests, status>>
\* code: host/src/integrations.ts:318
\* words: Closing stops the controller that was checking this server.
Close == /\ ~closed /\ closed' = TRUE /\ active' = 0 /\ UNCHANGED <<config, enabled, requests, status, history>>
\* words: One event from the integration status check lifecycle may advance the state.
Next == Begin \/ Read \/ Off \/ On \/ Close \/ Finish \/ Stale \/ Result
\* words: Start in the initial integration status check state, then take only modeled events or leave the state unchanged.
Spec == Init /\ [][Next]_vars
\* words: A server disabled through the Integrations action or a closed owner retains no active check.
DisabledHasNoController == (~enabled \/ closed) => active = 0
\* words: A disabled server stays off rather than reporting a connection.
OffNotConnected == ~enabled => status = "off"
====
