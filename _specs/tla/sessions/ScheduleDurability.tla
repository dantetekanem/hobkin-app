---- MODULE ScheduleDurability ----
\* models: packages/hobkin/src/cli/agent-schedule-runner.mjs packages/hobkin/src/cli/application.mjs packages/hobkin/src/cli/agent-schedules.mjs
\* words: One waiting or paused command, its last durable cancellation, and a possible restart before retry.
EXTENDS TLAPS
VARIABLES live, stored, dirty, acknowledged, expired, launched, restarted, flushed
vars == <<live, stored, dirty, acknowledged, expired, launched, restarted, flushed>>
Init == /\ live = TRUE /\ stored = TRUE /\ dirty = FALSE /\ acknowledged = FALSE
        /\ expired = FALSE /\ launched = FALSE /\ restarted = FALSE /\ flushed = FALSE
\* code: packages/hobkin/src/cli/agent-schedule-runner.mjs:226
Cancel == /\ live /\ ~launched /\ live' = FALSE /\ dirty' \in BOOLEAN
          /\ stored' = dirty' /\ acknowledged' = ~dirty'
          /\ UNCHANGED <<expired, launched, restarted, flushed>>
\* Dirty and no live schedules: an unsuccessful write stutters; a successful tick or close saves the cancellation.
\* code: packages/hobkin/src/cli/application.mjs:1617
Flush == /\ dirty /\ stored' = live /\ dirty' = FALSE /\ flushed' = TRUE
         /\ UNCHANGED <<live, acknowledged, expired, launched, restarted>>
\* code: packages/hobkin/src/cli/agent-schedule-runner.mjs:78
Restart == /\ ~restarted /\ live' = stored /\ dirty' = FALSE /\ restarted' = TRUE
           /\ UNCHANGED <<stored, acknowledged, expired, launched, flushed>>
\* Deadline reached before the next admission. Time after dispatch is outside this projection.
\* code: packages/hobkin/src/cli/agent-schedules.mjs:271
Deadline == /\ ~expired /\ ~launched /\ expired' = TRUE
            /\ UNCHANGED <<live, stored, dirty, acknowledged, launched, restarted, flushed>>
\* code: packages/hobkin/src/cli/agent-schedule-runner.mjs:247
RunNow == /\ live /\ ~expired /\ ~launched /\ launched' = TRUE
          /\ UNCHANGED <<live, stored, dirty, acknowledged, expired, restarted, flushed>>
Next == Cancel \/ Flush \/ Restart \/ Deadline \/ RunNow
Spec == Init /\ [][Next]_vars
Safe == /\ (acknowledged \/ flushed => ~stored /\ ~live)
        /\ (dirty => ~live /\ stored)
        /\ (launched => ~expired /\ ~acknowledged /\ ~flushed /\ ~dirty)
        /\ (~dirty => live = stored)
THEOREM Initial == Init => Safe
BY DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Cancel, Flush, Restart, Deadline, RunNow, vars
THEOREM Durable == Spec => []Safe
BY Initial, Step, PTL DEF Spec
====
