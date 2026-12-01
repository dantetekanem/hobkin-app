---- MODULE GroupDisclosure ----
EXTENDS TLAPS
\* models: ui/src/features/routines/groups.ts
VARIABLES choice, active
vars == <<choice, active>>
\* words: An untouched group starts with no visible activity.
Init == choice = "auto" /\ active = FALSE
\* words: Explicit open or fold takes priority over activity.
Expanded == IF choice = "auto" THEN active ELSE choice = "open"
\* code: ui/src/features/routines/groups.ts:29
\* words: The user can open or fold the group.
Choose == /\ choice' \in {"open", "fold"}
          /\ UNCHANGED active
\* code: ui/src/features/routines/groups.ts:29
\* words: Visible activity may change independently of the choice.
Refresh == /\ active' \in BOOLEAN
           /\ UNCHANGED choice
Next == Choose \/ Refresh
Spec == Init /\ [][Next]_vars
\* words: Explicit disclosure is respected and untouched disclosure follows activity.
Safe == /\ choice \in {"auto", "open", "fold"}
        /\ active \in BOOLEAN
        /\ (choice = "open" => Expanded)
        /\ (choice = "fold" => ~Expanded)
        /\ (choice = "auto" => Expanded = active)
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Expanded
THEOREM StepSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Choose, Refresh, Expanded
====
