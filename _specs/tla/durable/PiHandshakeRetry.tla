---- MODULE PiHandshakeRetry ----
\* models: packages/hobkin/src/cli/handshake-retry-extension.mjs
\* models: packages/hobkin/src/cli/harnesses.mjs
\* words: An empty Codex TLS handshake error retries at most once per step without replaying completed tools, and surfaces a sanitized TLS error when retries end.
EXTENDS Naturals, TLAPS

\* One Pi run over a bounded number of tool steps (MaxSteps = 2).
\* 'classified' tracks whether handshakeRetry already rewrote one consecutive empty
\* EPROTO error on the current assistant call. Forward progress (a non-error assistant
\* message) or run settlement resets 'classified'. Completed tools ('toolsRan') are
\* never incremented by a retry step. 'everReset' witnesses settlement reset for TLC.
VARIABLES pc, classified, stepRetries, toolsRan, terminal, everReset
vars == <<pc, classified, stepRetries, toolsRan, terminal, everReset>>

\* code: packages/hobkin/src/cli/handshake-retry-extension.mjs:23
Init == /\ pc = "calling" /\ classified = FALSE /\ stepRetries = 0
        /\ toolsRan = 0 /\ terminal = "none" /\ everReset = FALSE

\* Assistant finishes a tool step and executes a tool; non-error message_end resets classified.
\* code: packages/hobkin/src/cli/handshake-retry-extension.mjs:27
ToolStep == /\ pc = "calling" /\ toolsRan < 2
            /\ toolsRan' = toolsRan + 1 /\ classified' = FALSE /\ stepRetries' = 0
            /\ UNCHANGED <<pc, terminal, everReset>>

\* Assistant completes with a normal reply.
\* code: packages/hobkin/src/cli/handshake-retry-extension.mjs:27
FinishOk == /\ pc = "calling"
            /\ pc' = "settled_ok" /\ classified' = FALSE /\ stepRetries' = 0
            /\ terminal' = "ok" /\ UNCHANGED <<toolsRan, everReset>>

\* Exact Codex EPROTO error on message_end. Only an empty, responseId-less error
\* when not already classified on this step and with Pi retries enabled enters retrying.
\* code: packages/hobkin/src/cli/handshake-retry-extension.mjs:31
HandshakeFail(empty, retryEnabled) ==
    /\ pc = "calling"
    /\ IF empty /\ ~classified /\ retryEnabled
       THEN /\ classified' = TRUE /\ pc' = "retrying" /\ terminal' = "none"
            /\ UNCHANGED <<stepRetries, toolsRan, everReset>>
       ELSE /\ pc' = "settled_err"
            /\ terminal' = "tls"
            /\ UNCHANGED <<classified, stepRetries, toolsRan, everReset>>

\* Pi AgentSession omits the failed assistant message and continues from the last tool result.
\* code: packages/hobkin/src/cli/handshake-retry-extension.mjs:34
RetryCall == /\ pc = "retrying" /\ stepRetries = 0
             /\ pc' = "calling" /\ stepRetries' = 1
             /\ UNCHANGED <<classified, toolsRan, terminal, everReset>>

\* Any non-handshake provider error ends the run without retrying via this extension.
\* code: packages/hobkin/src/cli/harnesses.mjs:1182
OtherError == /\ pc = "calling"
              /\ pc' = "settled_err" /\ terminal' = "other"
              /\ UNCHANGED <<classified, stepRetries, toolsRan, everReset>>

\* agent_settled resets classified for the next run on a kept process.
\* code: packages/hobkin/src/cli/handshake-retry-extension.mjs:24
ResetRun == /\ pc \in {"settled_ok", "settled_err"} /\ ~everReset
            /\ pc' = "calling" /\ classified' = FALSE /\ stepRetries' = 0
            /\ terminal' = "none" /\ everReset' = TRUE /\ UNCHANGED toolsRan

Next == ToolStep \/ FinishOk \/ (\E empty, enabled \in BOOLEAN : HandshakeFail(empty, enabled))
        \/ RetryCall \/ OtherError \/ ResetRun
Spec == Init /\ [][Next]_vars

TypeOK == /\ pc \in {"calling", "retrying", "settled_ok", "settled_err"}
          /\ classified \in BOOLEAN /\ stepRetries \in 0..1 /\ toolsRan \in 0..2
          /\ terminal \in {"none", "ok", "tls", "other"} /\ everReset \in BOOLEAN
BoundedRetry == /\ (pc = "retrying" => classified /\ stepRetries = 0)
                /\ (stepRetries = 1 => classified)
TerminalMatch == /\ (pc = "settled_ok" <=> terminal = "ok")
                 /\ (pc = "settled_err" <=> terminal \in {"tls", "other"})
                 /\ (pc \in {"calling", "retrying"} <=> terminal = "none")
Safe == TypeOK /\ BoundedRetry /\ TerminalMatch

Preserved == /\ toolsRan' >= toolsRan
             /\ (pc = "retrying" => toolsRan' = toolsRan)
             /\ (stepRetries' > stepRetries => pc = "retrying" /\ classified /\ stepRetries = 0)
             /\ (pc = "calling" /\ classified => pc' # "retrying")
NoReplayOrLoop == [][Preserved]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, BoundedRetry, TerminalMatch
LEMMA ProgressStep == Safe /\ (ToolStep \/ FinishOk) => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, BoundedRetry, TerminalMatch, Preserved, ToolStep, FinishOk
LEMMA FailureStep == Safe /\ ((\E empty, enabled \in BOOLEAN : HandshakeFail(empty, enabled)) \/ RetryCall \/ OtherError) => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, BoundedRetry, TerminalMatch, Preserved, HandshakeFail, RetryCall, OtherError
LEMMA ResetStep == Safe /\ [ResetRun]_vars => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, BoundedRetry, TerminalMatch, Preserved, ResetRun, vars
THEOREM Inductive == Safe /\ [Next]_vars => Safe' /\ Preserved
BY ProgressStep, FailureStep, ResetStep DEF Next
THEOREM AlwaysSafe == Spec => []Safe /\ NoReplayOrLoop
BY PTL, Initial, Inductive DEF Spec, NoReplayOrLoop
====
