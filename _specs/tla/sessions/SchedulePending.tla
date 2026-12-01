---- MODULE SchedulePending ----
EXTENDS Naturals
\* models: packages/hobkin/src/cli/agent-schedules.mjs
VARIABLES live, wakes, outcome, woke
vars == <<live, wakes, outcome, woke>>
\* words: One repeating command has always wake, stop on success, and no wake, run or lifetime cap.
Init == live = TRUE /\ wakes = 0 /\ outcome = "initial" /\ woke = FALSE
\* words: A pending result does not wake or trigger the stop rule.
\* code: packages/hobkin/src/cli/agent-schedules.mjs:347
Pending == live /\ outcome' = "pending" /\ woke' = FALSE /\ UNCHANGED <<live, wakes>>
\* words: A successful result wakes and ends the schedule.
\* code: packages/hobkin/src/cli/agent-schedules.mjs:356
Success == live /\ outcome' = "passed" /\ woke' = TRUE /\ wakes' = wakes + 1 /\ live' = FALSE
\* words: The bounded instance ends after success; pending can repeat arbitrarily.
Next == Pending \/ Success
\* words: Pending results never deliver a wake or end this uncapped schedule.
Safe == /\ (outcome = "pending" => live /\ ~woke /\ wakes = 0)
        /\ (outcome = "passed" => ~live /\ woke /\ wakes = 1)
        /\ (live => wakes = 0)
\* words: The initial schedule satisfies the invariant.
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
\* words: Each possible result preserves the invariant.
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Pending, Success
====
