---- MODULE PrivatePiInstall ----
\* models: host/src/pi/private.ts host/src/pi/desktop.ts host/src/host.ts
\* words: The installer shares a pending press, publishes only a verified private tree and preserves a concurrent installation.
EXTENDS TLAPS
VARIABLES phase, route, pressed, joined, verified, target, other
vars == <<phase, route, pressed, joined, verified, target, other>>
Init == /\ phase = "idle" /\ route \in {"missing","command","local"}
        /\ pressed = FALSE /\ joined = FALSE /\ verified = FALSE
        /\ target = "absent" /\ other = FALSE
\* code: host/src/host.ts:1726
Press == /\ phase \in {"idle","failed"} /\ phase' = "requested" /\ pressed' = TRUE
         /\ joined' = FALSE /\ UNCHANGED <<route, verified, target, other>>
\* code: host/src/pi/desktop.ts:142
Detect == /\ phase = "requested" /\ route = "missing" /\ route' \in {"command","local"}
          /\ UNCHANGED <<phase, pressed, joined, verified, target, other>>
\* code: host/src/pi/desktop.ts:142
Refuse == /\ phase = "requested" /\ route # "missing" /\ phase' = "refused"
          /\ UNCHANGED <<route, pressed, joined, verified, target, other>>
\* code: host/src/pi/private.ts:45
Stage == /\ phase = "requested" /\ route = "missing" /\ target = "absent" /\ phase' = "staging"
         /\ UNCHANGED <<route, pressed, joined, verified, target, other>>
\* code: host/src/pi/private.ts:57
Join == /\ phase = "staging" /\ ~joined /\ joined' = TRUE
        /\ UNCHANGED <<phase, route, pressed, verified, target, other>>
\* code: host/src/pi/private.ts:49
Verify == /\ phase = "staging" /\ phase' = "checked" /\ verified' = TRUE
          /\ UNCHANGED <<route, pressed, joined, target, other>>
\* code: host/src/pi/private.ts:50
Race == /\ phase \in {"requested","staging","checked"} /\ target = "absent" /\ other' = TRUE
        /\ target' = "existing" /\ UNCHANGED <<phase, route, pressed, joined, verified>>
\* code: host/src/pi/private.ts:50
Keep == /\ phase \in {"requested","checked"} /\ target = "existing" /\ phase' = "kept"
        /\ UNCHANGED <<route, pressed, joined, verified, target, other>>
\* code: host/src/pi/private.ts:53
Fail == /\ phase \in {"staging","checked"} /\ phase' = "failed" /\ verified' = FALSE
        /\ UNCHANGED <<route, pressed, joined, target, other>>
\* code: host/src/pi/private.ts:51
Publish == /\ phase = "checked" /\ target = "absent" /\ target' = "ours" /\ phase' = "done"
           /\ UNCHANGED <<route, pressed, joined, verified, other>>
Next == Press \/ Detect \/ Refuse \/ Stage \/ Join \/ Verify \/ Race \/ Keep \/ Fail \/ Publish
Spec == Init /\ [][Next]_vars
Consent == /\ (phase # "idle" => pressed)
           /\ (phase \in {"staging","checked","done"} => route = "missing")
Integrity == /\ (target = "ours" => (phase = "done" /\ verified))
             /\ (phase = "checked" => verified)
NoClobber == other => target = "existing"
Safe == Consent /\ Integrity /\ NoClobber
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Consent, Integrity, NoClobber
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Consent, Integrity, NoClobber, Next, Press, Detect, Refuse, Stage, Join, Verify, Race, Keep, Fail, Publish, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
