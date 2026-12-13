---- MODULE WorkerLine ----
EXTENDS Naturals, FiniteSets
\* models: packages/hobkin/src/cli/pool/worker-ops.mjs, packages/hobkin/src/cli/pool/worker-runner.mjs
CONSTANTS Jobs, Slots, Limit
VARIABLES state, runs, turn, issued, paired
vars == <<state, runs, turn, issued, paired>>
\* words: The jobs waiting in the worker's line, accepted beyond its slots, with no runner yet.
Waiting == {j \in Jobs : state[j] = "waiting"}
\* words: The jobs that hold one of the worker's slots: accepted with a runner, or running.
Holding == {j \in Jobs : state[j] \in {"accepted", "running"}}
\* words: The waiting job that was accepted before every other waiting job.
First(j) == j \in Waiting /\ \A k \in Waiting : turn[j] <= turn[k]
\* words: The worker is paired, knows no job yet, and no job has run or taken a turn in the line.
Init == /\ state = [j \in Jobs |-> "none"]
        /\ runs = [j \in Jobs |-> 0]
        /\ turn = [j \in Jobs |-> 0]
        /\ issued = 0
        /\ paired = TRUE
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:284
\* words: A new job gets a runner at once when a slot is free and nobody waits. A named check (098-check-evidence) is taken only so, never into the line.
AcceptNow(j) == /\ paired /\ state[j] = "none"
                /\ Cardinality(Holding) < Slots /\ Waiting = {}
                /\ state' = [state EXCEPT ![j] = "accepted"]
                /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:271
\* words: A new job takes the next turn in the line when the slots are busy or others wait, while the line has room.
AcceptToLine(j) == /\ paired /\ state[j] = "none"
                   /\ (Cardinality(Holding) >= Slots \/ Waiting # {})
                   /\ Cardinality(Waiting) < Limit
                   /\ state' = [state EXCEPT ![j] = "waiting"]
                   /\ turn' = [turn EXCEPT ![j] = issued + 1]
                   /\ issued' = issued + 1
                   /\ UNCHANGED <<runs, paired>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:97
\* words: The first waiting job gets its runner when a slot is free, while its coordinator still holds the worker.
Promote(j) == /\ paired /\ First(j)
              /\ Cardinality(Holding) < Slots
              /\ state' = [state EXCEPT ![j] = "accepted"]
              /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:87
\* words: A waiting job whose coordinator no longer holds the worker ends without running.
Drop(j) == /\ ~paired /\ state[j] = "waiting"
           /\ state' = [state EXCEPT ![j] = "ended"]
           /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-runner.mjs:351
\* words: A runner begins its accepted job, which counts one run.
Begin(j) == /\ state[j] = "accepted"
            /\ state' = [state EXCEPT ![j] = "running"]
            /\ runs' = [runs EXCEPT ![j] = runs[j] + 1]
            /\ UNCHANGED <<turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-runner.mjs:370
\* words: A running job ends, by its own end or by a stop its runner obeyed.
Finish(j) == /\ state[j] = "running"
             /\ state' = [state EXCEPT ![j] = "ended"]
             /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:60
\* words: A job whose runner died, started or not, ends and is never run again.
Crash(j) == /\ state[j] \in {"accepted", "running"}
            /\ state' = [state EXCEPT ![j] = "ended"]
            /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:377
\* words: A cancel ends a job that waits, or one whose runner has not begun, before it runs.
Cancel(j) == /\ state[j] \in {"waiting", "accepted"}
             /\ state' = [state EXCEPT ![j] = "ended"]
             /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:363
\* words: A withdraw ends only a job still waiting in the line, and leaves any other as it is.
Withdraw(j) == /\ state[j] = "waiting"
               /\ state' = [state EXCEPT ![j] = "ended"]
               /\ UNCHANGED <<runs, turn, issued, paired>>
\* code: packages/hobkin/src/cli/pool/worker-home.mjs:300
\* words: The worker is reset, so the coordinator that sent its jobs no longer holds it.
Reset == /\ paired /\ paired' = FALSE
         /\ UNCHANGED <<state, runs, turn, issued>>
\* words: The worker takes, starts, runs and ends jobs, and may be reset, in any order.
Next == \/ \E j \in Jobs : AcceptNow(j) \/ AcceptToLine(j) \/ Promote(j) \/ Drop(j) \/ Begin(j)
                              \/ Finish(j) \/ Crash(j) \/ Cancel(j) \/ Withdraw(j)
        \/ Reset
\* words: No job ever runs a second time.
OnceOnly == \A j \in Jobs : runs[j] <= 1
\* words: Never more jobs hold a slot than the worker has slots.
WithinSlots == Cardinality(Holding) <= Slots
\* words: Never more jobs wait than the line's limit.
WithinLimit == Cardinality(Waiting) <= Limit
\* words: A job that waits in the line has never run.
WaitingNeverRan == \A j \in Waiting : runs[j] = 0
\* words: While a job waits, no job that took a later turn has a runner or has run.
InOrder == \A j \in Waiting : \A k \in Jobs : turn[k] > turn[j] => (runs[k] = 0 /\ state[k] \in {"waiting", "ended"})
====
