---- MODULE NewProjectSubmission ----
\* models: ui/src/features/work/NewProjectSheet.tsx
\* words: A failed inspection can retry the same path. A pending add owns dismissal until refusal or a single receipt.
EXTENDS TLAPS
VARIABLES phase, closed, saved, focus
vars == <<phase, closed, saved, focus>>
Init == /\ phase = "looking" /\ closed = FALSE /\ saved = FALSE /\ focus = FALSE
\* code: ui/src/features/work/NewProjectSheet.tsx:145
Inspect == /\ ~closed /\ phase = "looking" /\ phase' \in {"ready","failed"} /\ UNCHANGED <<closed, saved, focus>>
\* code: ui/src/features/work/NewProjectSheet.tsx:229
Retry == /\ ~closed /\ phase = "failed" /\ phase' = "looking" /\ UNCHANGED <<closed, saved, focus>>
\* code: ui/src/features/work/NewProjectSheet.tsx:179
Add == /\ ~closed /\ phase = "ready" /\ phase' = "pending" /\ UNCHANGED <<closed, saved, focus>>
\* code: ui/src/features/work/NewProjectSheet.tsx:184
Refuse == /\ phase = "pending" /\ phase' = "ready" /\ UNCHANGED <<closed, saved, focus>>
\* code: ui/src/features/work/NewProjectSheet.tsx:186
Accept == /\ phase = "pending" /\ phase' = "done" /\ saved' = TRUE /\ UNCHANGED <<closed, focus>>
\* code: ui/src/features/work/NewProjectSheet.tsx:78
Close == /\ phase # "pending" /\ ~closed /\ closed' = TRUE /\ focus' = saved /\ UNCHANGED <<phase, saved>>
Next == Inspect \/ Retry \/ Add \/ Refuse \/ Accept \/ Close
Spec == Init /\ [][Next]_vars
Safe == /\ (closed => phase # "pending") /\ (saved <=> phase = "done") /\ (focus <=> closed /\ saved)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Inspect, Retry, Add, Refuse, Accept, Close, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
