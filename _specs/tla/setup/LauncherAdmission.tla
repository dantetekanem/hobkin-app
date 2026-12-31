---- MODULE LauncherAdmission ----
\* models: host/src/setup-launcher.ts host/src/launcher-models.ts
\* words: A proposed launcher may replace the observed command only after both probes, never over a newer edit.
EXTENDS TLAPS
VARIABLES stage, changed, saved, restarted
vars == <<stage, changed, saved, restarted>>
Init == /\ stage = "new" /\ changed = FALSE /\ saved = FALSE /\ restarted = FALSE
\* code: host/src/setup-launcher.ts:78
Version == /\ stage = "new" /\ stage' = "supported" /\ UNCHANGED <<changed, saved, restarted>>
\* code: host/src/setup-launcher.ts:85
Catalog == /\ stage = "supported" /\ stage' = "listed" /\ UNCHANGED <<changed, saved, restarted>>
\* code: host/src/setup-launcher.ts:87
Failed == /\ stage \in {"new", "supported"} /\ stage' = "failed" /\ UNCHANGED <<changed, saved, restarted>>
\* code: host/src/setup-launcher.ts:75
Retry == /\ stage = "failed" /\ stage' = "new" /\ changed' = FALSE /\ UNCHANGED <<saved, restarted>>
\* code: host/src/setup-launcher.ts:113
Edit == /\ ~saved /\ changed' = TRUE /\ UNCHANGED <<stage, saved, restarted>>
\* code: host/src/setup-launcher.ts:89
Commit == /\ ~changed /\ stage = "listed" /\ saved' = TRUE /\ UNCHANGED <<stage, changed, restarted>>
\* code: host/src/setup-launcher.ts:90
Restart == /\ saved /\ restarted' = TRUE /\ UNCHANGED <<stage, changed, saved>>
Next == Version \/ Catalog \/ Failed \/ Retry \/ Edit \/ Commit \/ Restart
Spec == Init /\ [][Next]_vars
Safe == /\ (saved => (stage = "listed" /\ ~changed)) /\ (restarted => saved)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Version, Catalog, Failed, Retry, Edit, Commit, Restart, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
