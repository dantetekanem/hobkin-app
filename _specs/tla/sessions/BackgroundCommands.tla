---- MODULE BackgroundCommands ----
\* models: packages/hobkin/src/cli/background-commands.mjs
\* models: packages/hobkin/src/cli/application.mjs
\* words: One owner, one invocation and an explicit retry. A shell can outlive a turn but not its owner's control.
EXTENDS Naturals, TLAPS

VARIABLES open, access, phase, cause, children, wakes, note, retry, admitted
vars == <<open, access, phase, cause, children, wakes, note, retry, admitted>>
Ended == {"succeeded", "failed", "stopped"}
Live == {"running", "stopping"}
Permissions == {"granted", "restricted"}

Init == /\ open = TRUE /\ access = "idle" /\ phase = "new" /\ cause = "none"
        /\ children = 0 /\ wakes = 0 /\ note \in BOOLEAN /\ retry = FALSE /\ admitted = "none"

\* words: A private Pi bridge or a CLI token is bound to this owner for the active turn only.
\* code: packages/hobkin/src/cli/application.mjs:1819
Bind(p) == /\ open /\ access = "idle" /\ access' = p
           /\ UNCHANGED <<open, phase, cause, children, wakes, note, retry, admitted>>

\* words: An expired grant cannot control the command. The next turn may get a different grant.
\* code: packages/hobkin/src/cli/application.mjs:1832
Unbind == /\ access # "idle" /\ access' = "idle"
          /\ UNCHANGED <<open, phase, cause, children, wakes, note, retry, admitted>>

\* words: A new id has its own notification count. Track one explicit retry, not the prior id's history.
\* code: packages/hobkin/src/cli/background-commands.mjs:133
Start == /\ open /\ access = "granted" /\ phase = "new"
         /\ phase' = "running" /\ children' = children + 1 /\ admitted' = access
         /\ UNCHANGED <<open, access, cause, wakes, note, retry>>

\* words: Only an ended invocation can be run again; it does not inherit a stop or an old callback.
\* code: packages/hobkin/src/cli/background-commands.mjs:101
Restart == /\ open /\ access = "granted" /\ phase \in Ended /\ ~retry
           /\ phase' = "running" /\ cause' = "none" /\ retry' = TRUE
           /\ children' = children + 1 /\ wakes' = 0 /\ admitted' = access
           /\ UNCHANGED <<open, access, note>>

\* words: A window stop or an authorized agent stop requests termination but does not release the slot.
\* code: packages/hobkin/src/cli/background-commands.mjs:167
Stop(by) == /\ open /\ phase = "running" /\ (by = "window" \/ access = "granted")
            /\ phase' = "stopping" /\ cause' = by
            /\ UNCHANGED <<open, access, children, wakes, note, retry, admitted>>

\* words: The unique shell settlement releases the slot. Stop wins over a late success or failure.
\* code: packages/hobkin/src/cli/background-commands.mjs:151
Exit(result) == /\ phase \in Live /\ children' = children - 1
                /\ phase' = (IF phase = "stopping" THEN "stopped" ELSE result)
                /\ wakes' = (IF open /\ note /\ cause # "agent" THEN wakes + 1 ELSE wakes)
                /\ UNCHANGED <<open, access, cause, note, retry, admitted>>

\* words: Owner end, reset or shutdown removes the row and disarms the wake even during a window stop.
\* code: packages/hobkin/src/cli/background-commands.mjs:176
Release == /\ open /\ open' = FALSE /\ access' = "idle"
           /\ phase' = (IF phase = "running" THEN "stopping" ELSE phase)
           /\ cause' = (IF phase = "running" THEN "owner" ELSE cause)
           /\ UNCHANGED <<children, wakes, note, retry, admitted>>

Next == \/ \E p \in Permissions : Bind(p)
        \/ Unbind \/ Start \/ Restart
        \/ \E by \in {"agent", "window"} : Stop(by)
        \/ \E result \in {"succeeded", "failed"} : Exit(result)
        \/ Release
Spec == Init /\ [][Next]_vars

TypeOK == /\ open \in BOOLEAN /\ note \in BOOLEAN /\ retry \in BOOLEAN
          /\ access \in Permissions \cup {"idle"} /\ phase \in Live \cup Ended \cup {"new"}
          /\ cause \in {"none", "window", "agent", "owner"}
          /\ children \in {0, 1} /\ wakes \in {0, 1}
Safe == /\ TypeOK
        /\ (admitted = (IF phase = "new" THEN "none" ELSE "granted"))
        /\ (children = 1 <=> phase \in Live)
        /\ (cause # "none" <=> phase \in {"stopping", "stopped"})
        /\ (cause = "owner" => ~open)
        /\ (~open => access = "idle" /\ phase # "running")
        /\ (wakes = 1 => note /\ phase \in Ended /\ cause \in {"none", "window"})
        /\ (open /\ note /\ phase \in Ended /\ cause # "agent" => wakes = 1)

THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Permissions, Live, Ended

THEOREM StepSafe == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, Live, Ended, Permissions, Next, Bind, Unbind, Start, Restart, Stop, Exit, Release, vars

THEOREM AlwaysSafe == Spec => []Safe
BY InitSafe, StepSafe, PTL DEF Spec
====
