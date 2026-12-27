---- MODULE ReadRecovery ----
\* models: ui/src/features/work/use-whole-queue.ts ui/src/features/project/use-project.ts ui/src/features/work/QueueSheet.tsx
\* words: A matching read alone can confirm emptiness. A failed refresh can retain text but Retry cannot issue a write.
EXTENDS TLAPS
VARIABLES state, retained, empty, writing, retrying
vars == <<state, retained, empty, writing, retrying>>
Init == /\ state = "loading" /\ retained = FALSE /\ empty = FALSE /\ writing = FALSE /\ retrying = FALSE
\* code: ui/src/features/work/use-whole-queue.ts:20
Read == /\ state = "loading" /\ state' = "current" /\ retained' \in BOOLEAN /\ empty' = ~retained'
        /\ retrying' = FALSE /\ UNCHANGED writing
\* code: ui/src/features/project/use-project.ts:123
Fail == /\ state = "loading" /\ state' = "failed" /\ retrying' = FALSE
        /\ UNCHANGED <<retained, empty, writing>>
\* code: ui/src/features/project/use-project.ts:167
Retry == /\ state = "failed" /\ state' = "loading" /\ retrying' = TRUE
         /\ UNCHANGED <<retained, empty, writing>>
\* code: ui/src/features/project/use-project.ts:171
Write == /\ state = "current" /\ ~writing /\ writing' = TRUE /\ UNCHANGED <<state, retained, empty, retrying>>
\* code: ui/src/features/project/use-project.ts:186
Refresh == /\ state = "current" /\ state' = "loading" /\ empty' = FALSE /\ writing' = FALSE
           /\ UNCHANGED <<retained, retrying>>
\* code: ui/src/features/project/use-project.ts:110
SwitchOwner == /\ state' = "loading" /\ retained' = FALSE /\ empty' = FALSE /\ writing' = FALSE /\ retrying' = FALSE
Next == Read \/ Fail \/ Retry \/ Write \/ Refresh \/ SwitchOwner
Spec == Init /\ [][Next]_vars
Safe == /\ (empty => state = "current") /\ (writing => state = "current")
        /\ (retrying => (state = "loading" /\ ~writing))
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Read, Fail, Retry, Write, Refresh, SwitchOwner, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
