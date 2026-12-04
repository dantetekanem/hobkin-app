---- MODULE IntegrationDisplay ----
EXTENDS Naturals
\* models: ui/src/features/integrations/source.ts
VARIABLES live, reading
vars == <<live, reading>>
\* words: The disconnected screen starts with no host reading.
Init == /\ live = FALSE
        /\ reading = "none"
\* code: ui/src/features/integrations/source.ts:9
\* words: Host connection changes independently of the last reading.
Connect == /\ live' = TRUE
           /\ UNCHANGED reading
Disconnect == /\ live' = FALSE
              /\ UNCHANGED reading
\* code: ui/src/features/integrations/source.ts:9
\* words: A host reading can contain servers or be empty or absent.
Read == /\ reading' \in {"none", "empty", "servers"}
        /\ UNCHANGED live
Next == Connect \/ Disconnect \/ Read
\* words: Display originates exclusively from one source.
Display == IF ~live THEN "sample"
           ELSE IF reading = "servers" THEN "servers" ELSE "empty"
\* words: A connected screen never displays sample servers.
Invariant == /\ live \in BOOLEAN
             /\ reading \in {"none", "empty", "servers"}
             /\ (live /\ reading = "servers" => Display = "servers")
             /\ (live /\ reading # "servers" => Display = "empty")
             /\ (~live => Display = "sample")
THEOREM InitialSafety == Init => Invariant
BY DEF Init, Invariant, Display
THEOREM StepSafety == Invariant /\ Next => Invariant'
BY DEF Invariant, Next, Connect, Disconnect, Read, Display
====
