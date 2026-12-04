---- MODULE GroupDisclosure ----
EXTENDS TLAPS
\* models: ui/src/features/routines/groups.ts, ui/src/features/routines/store.ts
VARIABLES choice, active, saved
vars == <<choice, active, saved>>
\* words: An untouched group starts with no visible activity.
Init == choice = "auto" /\ active = FALSE /\ saved = "auto"
\* words: Explicit open or fold takes priority over activity.
Expanded == IF choice = "auto" THEN active ELSE choice = "open"
\* code: ui/src/features/routines/store.ts:179
\* words: The user chooses disclosure and the window stores the choice.
Choose == /\ choice' \in {"open", "fold"}
          /\ saved' = choice'
          /\ UNCHANGED active
\* code: ui/src/features/routines/groups.ts:29
\* words: Visible activity may change independently of the choice.
Refresh == /\ active' \in BOOLEAN
           /\ UNCHANGED <<choice, saved>>
\* code: ui/src/features/routines/store.ts:284
\* words: Reload restores the saved choice while activity can change.
Reload == /\ choice' = saved
          /\ active' \in BOOLEAN
          /\ UNCHANGED saved
\* code: ui/src/features/routines/store.ts:181
\* words: Opening a routine from the sky opens and stores its group.
SkyOpen == /\ choice' = "open"
           /\ saved' = "open"
           /\ UNCHANGED active
Next == Choose \/ Refresh \/ Reload \/ SkyOpen
Spec == Init /\ [][Next]_vars
\* words: Explicit disclosure is respected and untouched disclosure follows activity.
Safe == /\ choice \in {"auto", "open", "fold"}
        /\ saved = choice
        /\ active \in BOOLEAN
        /\ (choice = "open" => Expanded)
        /\ (choice = "fold" => ~Expanded)
        /\ (choice = "auto" => Expanded = active)
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Expanded
THEOREM StepSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Choose, Refresh, Reload, SkyOpen, Expanded
====
