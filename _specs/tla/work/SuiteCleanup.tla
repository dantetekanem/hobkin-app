---- MODULE SuiteCleanup ----
\* models: packages/hobkin/src/cli/work/suite.mjs packages/hobkin/src/cli/work/suite-runner.mjs packages/hobkin/src/cli/work/end-program.mjs
\* words: Each suite command has a single control pipe. Only its sandboxed runner may stop a pinned process or verified descendant.
EXTENDS TLAPS
\* One arbitrary candidate per traversal. "worker" stands for an intact chain of parent ids; "stranger" includes unrelated group members.
\* "reused" stands for a different incarnation even if the number, group and parent happen to be the same.
VARIABLES phase, cause, pinned, private, candidate, current, token, delivered
vars == <<phase, cause, pinned, private, candidate, current, token, delivered>>
Owned == {"child", "worker"}
Choices == Owned \cup {"stranger", "unclear"}
Cuts == {"timeout", "abort", "hostExit"}
TypeOK == /\ phase \in {"new", "live", "pending", "found", "ready", "done"}
          /\ cause \in Cuts \cup {"none", "normal"}
          /\ pinned \in BOOLEAN /\ private \in BOOLEAN
          /\ candidate \in Choices /\ current \in Choices \cup {"reused"}
          /\ token \in Owned \cup {"none"} /\ delivered \in Owned \cup {"none"}
Init == /\ phase = "new" /\ cause = "none" /\ token = "none" /\ delivered = "none"
        /\ pinned = FALSE /\ private \in BOOLEAN /\ candidate \in Choices /\ current = candidate
\* code: packages/hobkin/src/cli/work/suite.mjs:387
Refuse == /\ phase = "new" /\ ~private /\ phase' = "done"
          /\ UNCHANGED <<cause,pinned,private,candidate,current,token,delivered>>
\* code: packages/hobkin/src/cli/work/end-program.mjs:49
Launch == /\ phase = "new" /\ private /\ phase' = "live"
          /\ pinned' \in BOOLEAN  \* no pin for observe mode or any missing spawn identity
          /\ UNCHANGED <<cause,private,candidate,current,token,delivered>>
\* code: packages/hobkin/src/cli/work/suite-runner.mjs:46
Exit == /\ phase \in {"live","pending"} /\ phase' = "done" /\ cause' = "normal"
        /\ UNCHANGED <<pinned,private,candidate,current,token,delivered>>
\* code: packages/hobkin/src/cli/work/suite.mjs:425
ClosePipe == /\ phase = "live" /\ phase' = "pending" /\ cause' \in Cuts
             /\ UNCHANGED <<pinned,private,candidate,current,token,delivered>>
\* code: packages/hobkin/src/cli/work/end-program.mjs:54
LoseIsolation == /\ phase \in {"live","pending"} /\ private /\ private' = FALSE
                 /\ UNCHANGED <<phase,cause,pinned,candidate,current,token,delivered>>
\* code: packages/hobkin/src/cli/work/end-program.mjs:55
Reuse == /\ phase \in {"live","pending","found","ready"} /\ current # "reused" /\ current' = "reused"
         /\ UNCHANGED <<phase,cause,pinned,private,candidate,token,delivered>>
CanTrace == pinned /\ private /\ candidate \in Owned /\ current = candidate
\* code: packages/hobkin/src/cli/work/end-program.mjs:59
Discover == /\ phase = "pending" /\ CanTrace /\ phase' = "found"
            /\ UNCHANGED <<cause,pinned,private,candidate,current,token,delivered>>
\* code: packages/hobkin/src/cli/work/end-program.mjs:71
Recheck == /\ phase = "found" /\ current = candidate /\ phase' = "ready" /\ token' = current
           /\ UNCHANGED <<cause,pinned,private,candidate,current,delivered>>
\* code: packages/hobkin/src/cli/work/end-program.mjs:72
Skip == /\ ((phase = "pending" /\ ~CanTrace) \/ (phase = "found" /\ current # candidate))
        /\ phase' = "done" /\ UNCHANGED <<cause,pinned,private,candidate,current,token,delivered>>
\* The syscall checks the version and takes a reference atomically. Errors can only drop a delivery.
\* code: packages/hobkin/src/cli/work/end-program.mjs:78
Kernel == /\ phase = "ready" /\ phase' = "done"
          /\ delivered' = IF current = token THEN current ELSE "none"
          /\ UNCHANGED <<cause,pinned,private,candidate,current,token>>
Next == Refuse \/ Launch \/ Exit \/ ClosePipe \/ LoseIsolation \/ Reuse \/ Discover \/ Recheck \/ Skip \/ Kernel
Spec == Init /\ [][Next]_vars
\* The command intentionally stops once; late requests cannot cause a second delivery.
StopsOnlyWhenFinished == (~ENABLED Next) => phase = "done"
Safe == /\ (phase \in {"pending","found","ready"} => cause \in Cuts)
        /\ (phase \in {"found","ready"} => pinned /\ private /\ candidate \in Owned)
        /\ (phase = "ready" => token = candidate)
        /\ (delivered # "none" => /\ phase = "done" /\ cause \in Cuts /\ pinned /\ private
                                   /\ delivered \in Owned /\ delivered = candidate /\ delivered = current /\ delivered = token)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, vars, Refuse, Launch, Exit, ClosePipe, LoseIsolation, Reuse, Discover, CanTrace, Recheck, Skip, Kernel
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
