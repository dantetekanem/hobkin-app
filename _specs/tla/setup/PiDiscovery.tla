---- MODULE PiDiscovery ----
\* models: host/src/pi/desktop.ts host/src/host.ts host/src/setup-launcher.ts
\* words: Discovery shares an in-flight check. Only the winning command may supply models, and a failed probe never selects personal Pi.
EXTENDS TLAPS
VARIABLES available, chosen, phase, joined, edited, saved, account
vars == <<available, chosen, phase, joined, edited, saved, account>>
External == {"configured", "path"}
Winner == IF "configured" \in available THEN "configured"
          ELSE IF "path" \in available THEN "path"
          ELSE IF "local" \in available THEN "local" ELSE "missing"
Init == /\ available \in SUBSET (External \cup {"local"})
        /\ chosen = "none" /\ phase = "start" /\ account = "none"
        /\ joined = FALSE /\ edited = FALSE /\ saved = FALSE
\* code: host/src/pi/desktop.ts:108
Select == /\ phase = "start" /\ chosen' = Winner
          /\ phase' = IF Winner \in External THEN "checking" ELSE "localCheck"
          /\ UNCHANGED <<available, joined, edited, saved, account>>
\* code: host/src/pi/desktop.ts:107
Join == /\ phase \in {"checking", "supported"} /\ ~joined /\ joined' = TRUE
        /\ UNCHANGED <<available, chosen, phase, edited, saved, account>>
\* code: host/src/pi/desktop.ts:85
Version == /\ phase = "checking" /\ phase' = "supported"
           /\ UNCHANGED <<available, chosen, joined, edited, saved, account>>
\* code: host/src/pi/desktop.ts:91
Models == /\ phase = "supported" /\ phase' = "listed"
          /\ UNCHANGED <<available, chosen, joined, edited, saved, account>>
\* code: host/src/setup-launcher.ts:112
Edit == /\ phase \in {"checking","supported","listed"} /\ ~edited /\ edited' = TRUE
        /\ UNCHANGED <<available, chosen, phase, joined, saved, account>>
\* code: host/src/pi/desktop.ts:93
Block == /\ phase \in {"checking", "supported"} \/ (phase = "listed" /\ edited)
         /\ phase' = "blocked"
         /\ UNCHANGED <<available, chosen, joined, edited, saved, account>>
\* A conflicting config starts a different admission. A retry here keeps the original command.
\* code: host/src/pi/desktop.ts:116
Retry == /\ phase = "blocked" /\ ~edited /\ phase' = "checking" /\ joined' = FALSE
         /\ UNCHANGED <<available, chosen, edited, saved, account>>
\* code: host/src/pi/desktop.ts:98
Admit == /\ phase = "listed" /\ ~edited /\ phase' = "admitted"
         /\ saved' = (chosen # "configured")
         /\ UNCHANGED <<available, chosen, joined, edited, account>>
\* code: host/src/pi/desktop.ts:122
UseCommand == /\ phase = "admitted" /\ account' = chosen /\ phase' = "ready"
              /\ UNCHANGED <<available, chosen, joined, edited, saved>>
\* code: host/src/pi/desktop.ts:123
UseLocal == /\ phase = "localCheck" /\ chosen = "local" /\ account' = "local" /\ phase' = "ready"
            /\ UNCHANGED <<available, chosen, joined, edited, saved>>
\* code: host/src/pi/desktop.ts:137
Offer == /\ phase = "localCheck" /\ chosen = "missing" /\ phase' = "offer"
         /\ UNCHANGED <<available, chosen, joined, edited, saved, account>>
Next == Select \/ Join \/ Version \/ Models \/ Edit \/ Block \/ Retry \/ Admit \/ UseCommand \/ UseLocal \/ Offer
Spec == Init /\ [][Next]_vars
Priority == /\ (phase = "start" => chosen = "none") /\ (phase # "start" => chosen = Winner)
            /\ (phase \in {"checking","supported","listed","blocked","admitted"} => chosen \in External)
            /\ (phase = "localCheck" => chosen \in {"local","missing"})
NoFallback == /\ (phase = "offer" => chosen = "missing")
              /\ (phase # "ready" => account = "none")
              /\ (phase = "ready" => (account = chosen /\ chosen # "missing" /\ ~edited))
Verified == /\ (saved => (chosen = "path" /\ phase \in {"admitted","ready"}))
            /\ (phase \in {"start","localCheck","admitted"} => ~edited)
Safe == Priority /\ NoFallback /\ Verified
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Priority, NoFallback, Verified, External
THEOREM Step == Safe /\ [Next]_vars => Safe'
<1>1. Safe /\ Select => Safe'
  BY SMT DEF Select, Safe, Priority, NoFallback, Verified, Winner, External
<1>2. Safe /\ (Join \/ Version \/ Models \/ Edit \/ Block \/ Retry) => Safe'
  BY SMT DEF Join, Version, Models, Edit, Block, Retry, Safe, Priority, NoFallback, Verified, Winner, External
<1>3. Safe /\ (Admit \/ UseCommand \/ UseLocal \/ Offer) => Safe'
  BY SMT DEF Admit, UseCommand, UseLocal, Offer, Safe, Priority, NoFallback, Verified, Winner, External
<1>4. QED BY <1>1, <1>2, <1>3 DEF Next, vars, Safe, Priority, NoFallback, Verified, Winner
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
