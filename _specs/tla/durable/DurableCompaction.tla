---- MODULE DurableCompaction ----
\* models: packages/hobkin/src/cli/harnesses.mjs
\* models: packages/hobkin/src/cli/context-meter.mjs
\* words: A full durable chat must make room before a new prompt. Losing the checkpoint reply must not replay work.
EXTENDS Naturals, TLAPS

\* One full projection with automatic compaction enabled. Pi owns atomic checkpoint append,
\* projection on open and refusal of truncated arguments. A crash may separate the append
\* from its acknowledgement. Reopen is a new external request, never a retry timer. Once
\* dispatched, model just the turn boundaries, not model inference or new user inputs.
VARIABLES pc, tries, saved, sends, cuts, progressed
vars == <<pc, tries, saved, sends, cuts, progressed>>
Inspecting == {"open", "reopened"}
Preflight == Inspecting \cup {"checking", "compacting", "appended", "ready"}
Sent == {"running", "stopped", "finished"}
Init == /\ pc = "open" /\ tries = 0 /\ saved = 0
        /\ sends = 0 /\ cuts = 0 /\ progressed = FALSE

\* The meter shows pressure if interrupted before append, unknown usage after append.
\* code: packages/hobkin/src/cli/harnesses.mjs:478
ReadProjection == /\ pc \in Inspecting
                  /\ pc' = IF saved = 0 THEN "checking" ELSE "ready"
                  /\ UNCHANGED <<tries, saved, sends, cuts, progressed>>

\* Only a confirmed idle, matching session with no pending messages takes this path.
\* code: packages/hobkin/src/cli/harnesses.mjs:488
Compact == /\ pc = "checking" /\ pc' = "compacting" /\ tries' = tries + 1
           /\ UNCHANGED <<saved, sends, cuts, progressed>>

\* Pi persists before resolving the compact RPC. This step includes no provider prompt dispatch by Hobkin.
\* code: packages/hobkin/src/cli/harnesses.mjs:488
Append == /\ pc = "compacting" /\ pc' = "appended" /\ saved' = saved + 1
          /\ UNCHANGED <<tries, sends, cuts, progressed>>

\* code: packages/hobkin/src/cli/harnesses.mjs:489
Confirm == /\ pc = "appended" /\ pc' = "ready"
           /\ UNCHANGED <<tries, saved, sends, cuts, progressed>>

\* Busy, rejected or ineffective: no prompt, no retry on this admission.
\* code: packages/hobkin/src/cli/harnesses.mjs:491
Refuse == /\ pc \in {"checking", "compacting", "appended"} /\ pc' = "failed"
          /\ UNCHANGED <<tries, saved, sends, cuts, progressed>>

\* code: packages/hobkin/src/cli/harnesses.mjs:1002
Interrupt == /\ pc \in Preflight /\ pc' = "interrupted"
             /\ UNCHANGED <<tries, saved, sends, cuts, progressed>>

\* code: packages/hobkin/src/cli/harnesses.mjs:1032
Reopen == /\ pc = "interrupted" /\ pc' = "reopened" /\ tries' = 0
          /\ UNCHANGED <<saved, sends, cuts, progressed>>

\* code: packages/hobkin/src/cli/harnesses.mjs:1038
Dispatch == /\ pc = "ready" /\ pc' = "running" /\ sends' = sends + 1
            /\ UNCHANGED <<tries, saved, cuts, progressed>>

\* Pi may naturally continue after one refused batch. The second ends this admission.
\* code: packages/hobkin/src/cli/harnesses.mjs:848
Truncated == /\ pc = "running" /\ cuts' = cuts + 1
             /\ pc' = IF cuts = 1 THEN "stopped" ELSE "running"
             /\ UNCHANGED <<tries, saved, sends, progressed>>

\* progressed records a non-truncated boundary for TLC coverage only.
\* code: packages/hobkin/src/cli/harnesses.mjs:852
Progress == /\ pc = "running" /\ cuts' = 0 /\ progressed' = TRUE
            /\ UNCHANGED <<pc, tries, saved, sends>>

\* code: packages/hobkin/src/cli/harnesses.mjs:969
Finish == /\ pc = "running" /\ pc' = "finished"
          /\ UNCHANGED <<tries, saved, sends, cuts, progressed>>

Next == ReadProjection \/ Compact \/ Append \/ Confirm \/ Refuse \/ Interrupt \/ Reopen
        \/ Dispatch \/ Truncated \/ Progress \/ Finish
Spec == Init /\ [][Next]_vars
TypeOK == /\ pc \in Preflight \cup Sent \cup {"failed", "interrupted"}
          /\ tries \in 0..1 /\ saved \in 0..1 /\ sends \in 0..1
          /\ cuts \in 0..2 /\ progressed \in BOOLEAN
Gate == /\ (pc \in Inspecting \cup {"checking"} => tries = 0)
        /\ (pc \in {"checking", "compacting"} => saved = 0)
        /\ (pc \in {"appended", "ready"} \cup Sent => saved = 1)
NoReplay == /\ (pc \in Sent <=> sends = 1) /\ sends <= saved
Bounded == /\ (pc \notin Sent => cuts = 0) /\ (cuts = 2 <=> pc = "stopped")
Safe == TypeOK /\ Gate /\ NoReplay /\ Bounded
Preserved == saved' >= saved /\ sends' >= sends
NoRollback == [][Preserved]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Gate, NoReplay, Bounded, Preflight, Inspecting, Sent
THEOREM Inductive == Safe /\ [Next]_vars => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, Gate, NoReplay, Bounded, Preserved, Preflight, Inspecting, Sent,
           vars, Next, ReadProjection, Compact, Append, Confirm, Refuse, Interrupt,
           Reopen, Dispatch, Truncated, Progress, Finish
THEOREM AlwaysSafe == Spec => []Safe /\ NoRollback
BY PTL, Initial, Inductive DEF Spec, NoRollback
====
