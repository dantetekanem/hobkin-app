---- MODULE ProofInstall ----
\* models: packages/hobkin/src/cli/proof/setup.mjs host/src/setup-proof.ts
\* words: One home per key. A transfer's timeout settles before retry, and a missing proof system leaves TLC usable.
EXTENDS TLAPS
VARIABLES phase, shared, tlc, tlaps, timed
vars == <<phase, shared, tlc, tlaps, timed>>
Init == /\ phase = "idle" /\ shared = FALSE /\ tlc = FALSE /\ tlaps = FALSE /\ timed = FALSE
\* code: packages/hobkin/src/cli/proof/setup.mjs:165
Start == /\ phase \in {"idle","partial","failed"} /\ phase' = "running" /\ shared' = FALSE
         /\ UNCHANGED <<tlc, tlaps, timed>>
\* code: packages/hobkin/src/cli/proof/setup.mjs:162
Join == /\ phase = "running" /\ shared' = TRUE /\ UNCHANGED <<phase, tlc, tlaps, timed>>
\* code: packages/hobkin/src/cli/proof/setup.mjs:119
Keep == /\ phase = "running" /\ tlc' = TRUE /\ UNCHANGED <<phase, shared, tlaps, timed>>
\* code: packages/hobkin/src/cli/proof/setup.mjs:33
Timeout == /\ phase = "running" /\ timed' = TRUE /\ phase' = IF tlc THEN "partial" ELSE "failed"
           /\ UNCHANGED <<tlc, tlaps, shared>>
\* code: packages/hobkin/src/cli/proof/setup.mjs:186
Installed == /\ phase = "running" /\ tlc /\ phase' = "ready" /\ tlaps' = TRUE /\ UNCHANGED <<tlc, shared, timed>>
Next == Start \/ Join \/ Keep \/ Timeout \/ Installed
Spec == Init /\ [][Next]_vars
Safe == /\ (phase = "ready" <=> tlaps) /\ (tlaps => tlc) /\ (phase = "partial" => tlc)
        /\ (phase = "failed" => ~tlc)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Start, Join, Keep, Timeout, Installed, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
