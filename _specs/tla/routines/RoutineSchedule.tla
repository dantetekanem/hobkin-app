---------------- MODULE RoutineSchedule ----------------
\* models: packages/hobkin/src/cli/schedules.mjs, host/src/routines.ts
EXTENDS TLAPS
VARIABLES enabled, time
\* words: The persisted routine has a switch and one valid schedule shape.
vars == <<enabled, time>>
\* words: The file starts disabled with a single time.
Init == enabled = FALSE /\ time = "at"
\* words: A valid file has a Boolean switch and exactly one time shape.
Valid == enabled \in BOOLEAN /\ time \in {"at", "window"}
\* words: A switch change preserves the time shape.
\* code: packages/hobkin/src/cli/schedules.mjs:166
Switch == enabled' = ~enabled /\ UNCHANGED time
\* words: A valid time edit replaces the prior time shape.
\* code: packages/hobkin/src/cli/schedules.mjs:164
Edit == time' \in {"at", "window"} /\ UNCHANGED enabled
\* words: A rejected edit leaves the file untouched.
\* code: packages/hobkin/src/cli/schedules.mjs:169
Reject == UNCHANGED vars
\* words: Commands either edit a valid field or reject without writing.
Next == Switch \/ Edit \/ Reject
\* words: Start from a valid file and allow command steps and stuttering.
Spec == Init /\ [][Next]_vars
\* words: Initialization establishes the file invariant.
THEOREM Init => Valid
  BY DEF Init, Valid
\* words: Every command or stutter preserves a valid file shape.
THEOREM Valid /\ [Next]_vars => Valid'
  BY DEF Valid, Next, Switch, Edit, Reject, vars
========================================================
