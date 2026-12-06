---- MODULE ReviewChildCompletion ----
\* models: packages/change-review/src/git.ts, packages/change-review/src/entrytests.ts, packages/change-review/src/locked-ruby.ts, packages/change-review/src/proof-coverage.ts, packages/change-review/src/proof.ts, packages/change-review/src/scan.ts
\* words: One ordinary review child returns a single result on start failure, output close, or the post-exit output deadline.
EXTENDS Naturals
VARIABLES phase,result,timer,grace,stops,deliveries
\* words: These values describe the complete bounded state.
vars == <<phase,result,timer,grace,stops,deliveries>>

\* words: No command has been started or resolved yet.
Init == phase = "before" /\ result = "none" /\ timer = FALSE /\ grace = FALSE /\ stops = {} /\ deliveries = 0

\* words: A successfully started command has an execution deadline.
\* code: packages/change-review/src/git.ts:162
Start == phase = "before" /\ phase' = "running" /\ timer' = TRUE /\ UNCHANGED <<result,grace,stops,deliveries>>

\* words: A refused or failed start returns a not-started result.
\* code: packages/change-review/src/git.ts:130
NoStart == phase = "before" /\ phase' = "settled" /\ result' = "not-started" /\ deliveries' = deliveries+1 /\ UNCHANGED <<timer,grace,stops>>

\* words: A timeout, caller cancellation or full output buffer records its reason while the result is outstanding.
\* code: packages/change-review/src/git.ts:158
AskStop(k) == phase \in {"running","exited"} /\ k \in {"timeout","abort","overflow"} /\ (k = "timeout" => timer) /\ stops' = stops \cup {k} /\ UNCHANGED <<phase,result,timer,grace,deliveries>>

\* words: After exit, the original execution timer is removed and output gets a short grace period.
\* code: packages/change-review/src/git.ts:219
Exit == phase = "running" /\ phase' = "exited" /\ timer' = FALSE /\ grace' = TRUE /\ UNCHANGED <<result,stops,deliveries>>

\* words: Output close or the post-exit fallback resolves the result once and clears both deadlines.
\* code: packages/change-review/src/git.ts:179
Finish(r) == phase \in {"running","exited"} /\ r \in {"closed","cutoff"} /\ (r = "cutoff" => grace) /\ phase' = "settled" /\ result' = r /\ deliveries' = deliveries+1 /\ timer' = FALSE /\ grace' = FALSE /\ UNCHANGED stops

\* words: These are result-delivery steps, not an operating-system process-tree simulation.
Next == Start \/ NoStart \/ (\E k \in {"timeout","abort","overflow"} : AskStop(k)) \/ Exit \/ (\E r \in {"closed","cutoff"} : Finish(r))

\* words: The child phase, returned outcome, timers and stop observations stay within their finite ranges.
TypeOK == phase \in {"before","running","exited","settled"} /\ result \in {"none","not-started","closed","cutoff"} /\ timer \in BOOLEAN /\ grace \in BOOLEAN /\ stops \subseteq {"timeout","abort","overflow"} /\ deliveries \in 0..2

\* words: A settled caller has precisely one result and neither timer remains armed.
OneResult == ((phase = "settled") = (deliveries = 1)) /\ ((result = "none") = (deliveries = 0)) /\ (phase = "settled" => (~timer /\ ~grace))
====
