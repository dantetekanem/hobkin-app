---- MODULE FirstDefaults ----
\* models: host/src/first-models.ts host/src/owner.ts
\* words: Discovery observes the home before the asynchronous catalog read. One guarded save precedes live verification.
EXTENDS TLAPS
VARIABLES phase, lead, checks, tiers, edited, applied
vars == <<phase, lead, checks, tiers, edited, applied>>
Init == /\ phase = "idle" /\ lead = "empty" /\ checks = "empty" /\ tiers = "empty"
        /\ edited = FALSE /\ applied = FALSE
\* code: host/src/first-models.ts:59
Read == /\ phase = "idle" /\ lead = "empty" /\ phase' = "reading"
        /\ UNCHANGED <<lead, checks, tiers, edited, applied>>
\* code: host/src/first-models.ts:46
Edit == /\ phase = "reading" /\ lead' = "user" /\ edited' = TRUE
        /\ UNCHANGED <<phase, checks, tiers, applied>>
\* code: host/src/first-models.ts:50
Reject == /\ phase = "reading" /\ phase' = "idle" /\ UNCHANGED <<lead, checks, tiers, edited, applied>>
\* code: host/src/first-models.ts:43
Save == /\ phase = "reading" /\ ~edited /\ phase' = "saved"
        /\ lead' = "default" /\ checks' = "default" /\ tiers' = "default" /\ UNCHANGED <<edited, applied>>
\* code: host/src/owner.ts:800
Live == /\ phase = "saved" /\ phase' = "checked" /\ applied' \in BOOLEAN
        /\ UNCHANGED <<lead, checks, tiers, edited>>
Next == Read \/ Edit \/ Reject \/ Save \/ Live
Spec == Init /\ [][Next]_vars
Safe == /\ (edited <=> lead = "user") /\ (lead = "default" <=> phase \in {"saved","checked"})
        /\ (checks = "default" <=> lead = "default") /\ tiers = checks
        /\ (applied => phase = "checked")
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Read, Edit, Reject, Save, Live, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
