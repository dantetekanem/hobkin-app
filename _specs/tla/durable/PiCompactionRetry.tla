---- MODULE PiCompactionRetry ----
\* models: packages/hobkin/src/cli/pi-compaction.mjs
\* models: packages/hobkin/src/cli/pi-activity.mjs
\* words: A stalled Codex summary may retry its own part once. Only complete parts reach Pi's checkpoint.
EXTENDS Naturals, TLAPS

\* One threshold operation. Pi's history and turn prefix share a call if the
\* size estimate allows; only an oversized split needs a second successful part.
\* The timer abstracts 90s of silence. Lost races can still resolve but have no
\* authority over the next call. Pi owns the final append and the steering queue.
VARIABLES pc, parts, done, calls, retried, timer, late, saved
vars == <<pc, parts, done, calls, retried, timer, late, saved>>
\* code: packages/hobkin/src/cli/pi-compaction.mjs:122
Init == /\ pc = "stream" /\ done = 0 /\ calls = 1
        /\ \E split, fits \in BOOLEAN : parts = IF split /\ ~fits THEN 2 ELSE 1
        /\ retried = FALSE /\ timer = "armed" /\ late = FALSE /\ saved = FALSE

\* code: packages/hobkin/src/cli/pi-compaction.mjs:26
Progress == /\ pc = "stream" /\ timer' = "refreshed"
            /\ UNCHANGED <<pc, parts, done, calls, retried, late, saved>>

\* Timeout or provider error. Retryability includes Pi's retry preference.
\* code: packages/hobkin/src/cli/pi-compaction.mjs:18
Fail(retryable) ==
    /\ pc = "stream" /\ timer' = "off"
    /\ pc' = IF retryable /\ ~retried THEN "backoff" ELSE "cooldown"
    /\ UNCHANGED <<parts, done, calls, retried, late, saved>>

\* code: packages/hobkin/src/cli/pi-compaction.mjs:78
Retry == /\ pc = "backoff" /\ pc' = "stream" /\ retried' = TRUE /\ calls' = calls + 1
         /\ timer' = "armed" /\ UNCHANGED <<parts, done, late, saved>>

\* Promise.race is settled. late only witnesses this path for TLC.
\* code: packages/hobkin/src/cli/pi-compaction.mjs:30
LateResult == /\ (retried \/ pc \in {"backoff", "cooldown"}) /\ ~late /\ late' = TRUE
              /\ UNCHANGED <<pc, parts, done, calls, retried, timer, saved>>

\* code: packages/hobkin/src/cli/pi-compaction.mjs:31
Cancel == /\ pc \in {"stream", "backoff"} /\ pc' = "cancelled" /\ timer' = "off"
          /\ UNCHANGED <<parts, done, calls, retried, late, saved>>

\* A successful first half needs no replay when the second fails.
\* code: packages/hobkin/src/cli/pi-compaction.mjs:80
NextPart == /\ pc = "stream" /\ done = 0 /\ parts = 2 /\ done' = 1
            /\ calls' = calls + 1 /\ retried' = FALSE /\ timer' = "armed"
            /\ UNCHANGED <<pc, parts, late, saved>>

\* code: packages/hobkin/src/cli/pi-compaction.mjs:86
Complete == /\ pc = "stream" /\ done + 1 = parts /\ pc' = "completed"
            /\ done' = done + 1 /\ saved' = TRUE /\ timer' = "off"
            /\ UNCHANGED <<parts, calls, retried, late>>

\* A small tool result during cooldown defers the next check. Urgent pressure,
\* a new window/turn or expiry lets Pi decide immediately. Stop at that decision.
\* code: packages/hobkin/src/cli/pi-compaction.mjs:63
Check(urgent) == /\ pc = "cooldown" /\ pc' = IF urgent THEN "eligible" ELSE "deferred"
                 /\ UNCHANGED <<parts, done, calls, retried, timer, late, saved>>

Next == Progress \/ (\E r \in BOOLEAN : Fail(r)) \/ Retry \/ LateResult \/ Cancel
        \/ NextPart \/ Complete \/ (\E urgent \in BOOLEAN : Check(urgent))
Spec == Init /\ [][Next]_vars

TypeOK == /\ pc \in {"stream", "backoff", "cooldown", "completed", "cancelled", "eligible", "deferred"}
          /\ parts \in 1..2 /\ done \in 0..parts /\ calls \in 1..4
          /\ timer \in {"armed", "refreshed", "off"} /\ (timer # "off" <=> pc = "stream")
          /\ retried \in BOOLEAN /\ late \in BOOLEAN /\ saved \in BOOLEAN
Budget == /\ (parts = 1 => calls <= 2)
          /\ (done = 0 => calls <= (IF retried THEN 2 ELSE 1))
          /\ (done = 1 /\ ~retried => calls <= 3)
Checkpoint == (saved <=> pc = "completed") /\ (saved <=> done = parts)
NoPrematureRetry == pc = "backoff" => ~retried
Safe == TypeOK /\ Budget /\ Checkpoint /\ NoPrematureRetry
Preserved == /\ done' >= done /\ (saved => saved')
             /\ (pc \in {"cancelled", "cooldown", "eligible", "deferred"} => calls' = calls /\ ~saved')
             /\ (calls' > calls => done' > done \/ (pc = "backoff" /\ retried'))
NoReplay == [][Preserved]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Budget, Checkpoint, NoPrematureRetry
LEMMA Forward == Safe /\ NextPart => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, Budget, Checkpoint, NoPrematureRetry, Preserved, NextPart
LEMMA StreamStep == Safe /\ (Progress \/ Complete) => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, Budget, Checkpoint, NoPrematureRetry, Preserved, Progress, Complete
LEMMA FailureStep == Safe /\ ((\E r \in BOOLEAN : Fail(r)) \/ Retry \/ Cancel) => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, Budget, Checkpoint, NoPrematureRetry, Preserved, Fail, Retry, Cancel
LEMMA QuietStep == Safe /\ [LateResult \/ (\E urgent \in BOOLEAN : Check(urgent))]_vars => Safe' /\ Preserved
BY SMT DEF Safe, TypeOK, Budget, Checkpoint, NoPrematureRetry, Preserved, LateResult, Check, vars
THEOREM Inductive == Safe /\ [Next]_vars => Safe' /\ Preserved
BY Forward, StreamStep, FailureStep, QuietStep DEF Next
THEOREM AlwaysSafe == Spec => []Safe /\ NoReplay
BY PTL, Initial, Inductive DEF Spec, NoReplay
====
