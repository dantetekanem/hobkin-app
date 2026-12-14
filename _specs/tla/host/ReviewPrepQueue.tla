---- MODULE ReviewPrepQueue ----
\* models: host/src/review/reviews.ts, host/src/review/seat.ts
\* words: One seat deduplicates waiting preparation by target; a refresh can queue one more pass for a running target.
EXTENDS Naturals, Sequences, FiniteSets

\* Two targets; admission, graph and assessment execution, and shutdown are outside this model.
\* words: The configuration fixes the finite population used in this check.
CONSTANT Targets
\* words: The preparation queue and its worker, plus abstract ask and coverage bookkeeping.
VARIABLES queue, running, working, asked, history
\* words: The complete state tuple that a stuttering step leaves unchanged.
vars == <<queue, running, working, asked, history>>
\* words: The targets in the waiting list, without counting repeats.
Waiting == {queue[i] : i \in 1..Len(queue)}
\* words: Nothing is waiting or running and the worker is idle.
Init == /\ queue = <<>> /\ running = {} /\ working = FALSE /\ asked = {} /\ history = {}
\* words: Each field has a value in its bounded domain.
TypeOK == /\ queue \in Seq(Targets) /\ Len(queue) <= Cardinality(Targets)
          /\ running \subseteq Targets /\ working \in BOOLEAN /\ asked \subseteq Targets
          /\ history \subseteq {"joined", "refreshed", "finished", "stopped"}

\* code: host/src/review/reviews.ts:1421
\* words: An ask joins an existing waiting job or, without a refresh, a running job instead of scheduling a duplicate.
Join(t) == /\ (t \in Waiting \/ t \in running) /\ asked' = asked \cup {t}
           /\ history' = history \cup {"joined"} /\ UNCHANGED <<queue, running, working>>
\* code: host/src/review/reviews.ts:1439
\* words: Append a target that is neither waiting nor running.
Enqueue(t) == /\ t \notin Waiting \cup running /\ queue' = Append(queue,t)
              /\ UNCHANGED <<running, working, asked, history>>
\* code: host/src/review/reviews.ts:1439
\* words: A refresh while the target runs can line up one more pass if none is already waiting.
Refresh(t) == /\ t \in running /\ t \notin Waiting /\ queue' = Append(queue,t)
              /\ history' = history \cup {"refreshed"} /\ UNCHANGED <<running, working, asked>>
\* code: host/src/review/reviews.ts:1453
\* words: The worker takes the first waiting target and owns it until completion.
Claim == /\ Len(queue) > 0 /\ running = {} /\ queue' = Tail(queue) /\ running' = {Head(queue)} /\ working' = TRUE
         /\ UNCHANGED <<asked, history>>
\* code: host/src/review/reviews.ts:1474
\* words: Release the running target and keep working if another pass waits.
Finish == /\ running # {} /\ running' = {} /\ working' = (Len(queue) > 0)
          /\ history' = history \cup {"finished"} /\ UNCHANGED <<queue, asked>>
\* code: host/src/review/reviews.ts:2012
\* words: A stop matching a waiting job removes it without releasing a running job.
StopWaiting(t) == /\ t \in Waiting /\ queue' = SelectSeq(queue,LAMBDA x: x # t)
                  /\ asked' = asked \ {t} /\ working' = (running # {} \/ (Len(queue') > 0 /\ working))
                  /\ history' = history \cup {"stopped"} /\ UNCHANGED running
\* words: One event from the review preparation queue lifecycle may advance the state.
Next == (\E t \in Targets : Join(t) \/ Enqueue(t) \/ Refresh(t) \/ StopWaiting(t)) \/ Claim \/ Finish
\* words: Start with an empty queue and take only modeled events or leave the state unchanged.
Spec == Init /\ [][Next]_vars
\* words: At most one target runs, and it requires a working queue owner.
OneRunning == Cardinality(running) <= 1 /\ (running # {} => working)
\* words: No target occurs twice in the waiting list.
NoDuplicateQueued == Cardinality(Waiting) = Len(queue)
====
