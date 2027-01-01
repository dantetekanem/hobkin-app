---- MODULE BackgroundCommands ----
\* models: packages/hobkin/src/cli/background-commands.mjs
\* models: packages/hobkin/src/cli/application.mjs
\* models: packages/hobkin/src/cli/hobkins.mjs
\* words: One owner, one invocation and an explicit retry. A shell can outlive a turn but not its owner's control.
EXTENDS Naturals, TLAPS

VARIABLES scope, access, phase, cause, children, wakes, note, retry, admitted
vars == <<scope, access, phase, cause, children, wakes, note, retry, admitted>>
Ended == {"succeeded", "failed", "stopped"}
Live == {"running", "stopping"}
Permissions == {"granted", "restricted"}

Init == /\ scope = "original" /\ access = "idle" /\ phase = "new" /\ cause = "none"
        /\ children = 0 /\ wakes = 0 /\ note \in BOOLEAN /\ retry = FALSE /\ admitted = "none"

\* words: A private Pi bridge or a CLI token is bound to this owner for the active turn only.
\* code: packages/hobkin/src/cli/application.mjs:1821
Bind(p) == /\ scope # "closed" /\ access = "idle" /\ access' = p
           /\ UNCHANGED <<scope, phase, cause, children, wakes, note, retry, admitted>>

\* words: An expired grant cannot control the command. The next turn may get a different grant.
\* code: packages/hobkin/src/cli/application.mjs:1834
Unbind == /\ access # "idle" /\ access' = "idle"
          /\ UNCHANGED <<scope, phase, cause, children, wakes, note, retry, admitted>>

\* words: A new id has its own notification count. Track one explicit retry, not the prior id's history.
\* code: packages/hobkin/src/cli/background-commands.mjs:147
Start == /\ scope = "original" /\ access = "granted" /\ phase = "new"
         /\ phase' = "running" /\ children' = children + 1 /\ admitted' = access
         /\ UNCHANGED <<scope, access, cause, wakes, note, retry>>

\* words: Only an ended invocation can be run again; it does not inherit a stop or an old callback.
\* code: packages/hobkin/src/cli/background-commands.mjs:115
Restart == /\ scope = "original" /\ access = "granted" /\ phase \in Ended /\ ~retry
           /\ phase' = "running" /\ cause' = "none" /\ retry' = TRUE
           /\ children' = children + 1 /\ wakes' = 0 /\ admitted' = access
           /\ UNCHANGED <<scope, access, note>>

\* words: A window stop or an authorized agent stop requests termination but does not release the slot.
\* code: packages/hobkin/src/cli/background-commands.mjs:184
Stop(by) == /\ scope = "original" /\ phase = "running" /\ (by = "window" \/ access = "granted")
            /\ phase' = "stopping" /\ cause' = by
            /\ UNCHANGED <<scope, access, children, wakes, note, retry, admitted>>

\* words: The unique shell settlement releases the slot. Stop wins over a late success or failure.
\* code: packages/hobkin/src/cli/background-commands.mjs:166
Exit(result) == /\ phase \in Live /\ children' = children - 1
                /\ phase' = (IF phase = "stopping" THEN "stopped" ELSE result)
                /\ wakes' = (IF scope = "original" /\ note /\ cause # "agent" THEN wakes + 1 ELSE wakes)
                /\ UNCHANGED <<scope, access, cause, note, retry, admitted>>

\* words: Owner end or reset drops queued wakes. Shutdown of a running command also suppresses its completion.
\* code: packages/hobkin/src/cli/hobkins.mjs:1724
\* code: packages/hobkin/src/cli/background-commands.mjs:194
Release == /\ scope = "original" /\ scope' = "closed" /\ access' = "idle" /\ wakes' = 0
           /\ phase' = (IF phase = "running" THEN "stopping" ELSE phase)
           /\ cause' = (IF phase = "running" THEN "owner" ELSE cause)
           /\ UNCHANGED <<children, note, retry, admitted>>

\* words: Reopening the same conversation is a fresh scope. Reaping an earlier child cannot wake it or restore access.
\* code: packages/hobkin/src/cli/hobkins.mjs:1680
Reopen == /\ scope = "closed" /\ scope' = "reopened"
          /\ UNCHANGED <<access, phase, cause, children, wakes, note, retry, admitted>>

Next == \/ \E p \in Permissions : Bind(p)
        \/ Unbind \/ Start \/ Restart
        \/ \E by \in {"agent", "window"} : Stop(by)
        \/ \E result \in {"succeeded", "failed"} : Exit(result)
        \/ Release \/ Reopen
Spec == Init /\ [][Next]_vars

TypeOK == /\ scope \in {"original", "closed", "reopened"} /\ note \in BOOLEAN /\ retry \in BOOLEAN
          /\ access \in Permissions \cup {"idle"} /\ phase \in Live \cup Ended \cup {"new"}
          /\ cause \in {"none", "window", "agent", "owner"}
          /\ children \in {0, 1} /\ wakes \in {0, 1}
Safe == /\ TypeOK
        /\ (admitted = (IF phase = "new" THEN "none" ELSE "granted"))
        /\ (children = 1 <=> phase \in Live)
        /\ (cause # "none" <=> phase \in {"stopping", "stopped"})
        /\ (cause = "owner" => scope # "original")
        /\ (scope = "closed" => access = "idle")
        /\ (scope # "original" => phase # "running" /\ wakes = 0)
        /\ (wakes = 1 => note /\ phase \in Ended /\ cause \in {"none", "window"})
        /\ (scope = "original" /\ note /\ phase \in Ended /\ cause # "agent" => wakes = 1)

THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Permissions, Live, Ended

THEOREM StepSafe == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, Live, Ended, Permissions, Next, Bind, Unbind, Start, Restart, Stop, Exit, Release, Reopen, vars

THEOREM AlwaysSafe == Spec => []Safe
BY InitSafe, StepSafe, PTL DEF Spec
====
