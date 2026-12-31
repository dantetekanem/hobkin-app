---- MODULE AccountRoute ----
\* models: ui/src/features/onboarding/story.ts ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/ConnectPanel.tsx ui/src/features/onboarding/PiPanel.tsx
\* words: Setup reuses an external command's account, or offers a private Pi with its packages as a separate choice.
EXTENDS TLAPS
VARIABLES step, pi, usable, computer, origin, privateGoals, triedPrivate, witness
vars == <<step, pi, usable, computer, origin, privateGoals, triedPrivate, witness>>
\* Coverage witness only: no guard depends on this tag.
Witnesses == {"none", "catalog", "look-again", "repair-legacy", "sign-in", "cancel", "refuse", "read-back"}
Observed == {"legacy-repair", "missing", "external-failed", "external", "packages", "personal"}
Working(p) == p \in {"external", "packages", "personal"}
Blocked(p) == p \in {"legacy-repair", "missing", "external-failed"}
Account(p, ok) == IF ok THEN "ready" ELSE IF p = "external" THEN "catalog" ELSE "connect"
Route(p, ok) == IF Blocked(p) \/ p = "packages" THEN "pi" ELSE Account(p, ok)

Init == /\ step = "check" /\ pi = "pending" /\ usable = FALSE
        /\ computer \in {"unknown", "work", "personal"}
        /\ origin = "none" /\ privateGoals = FALSE /\ triedPrivate = FALSE /\ witness = "none"

\* words: A completed automatic check routes on the Pi facts and the catalog visible in the window.
\* code: ui/src/features/onboarding/story.ts:690
Discover == /\ step = "check" /\ pi' \in Observed /\ usable' \in BOOLEAN
            /\ step' = Route(pi', usable') /\ UNCHANGED <<computer, origin, privateGoals, triedPrivate, witness>>
\* words: A checked external Pi waits for its published catalog rather than showing personal sign-in.
\* code: ui/src/features/onboarding/Storyteller.tsx:670
Catalog == /\ step = "catalog" /\ usable' = TRUE /\ step' = "ready"
           /\ UNCHANGED <<pi, computer, origin, privateGoals, triedPrivate>>
           /\ witness' = "catalog"
\* words: Look again can retry a failed command; it cannot fall back to a personal Pi from that failure.
\* code: ui/src/features/onboarding/PiPanel.tsx:132
LookAgain == /\ step = "pi" /\ (pi = "external-failed" \/ (pi = "missing" /\ triedPrivate))
             /\ pi' \in (IF pi = "external-failed" THEN {"external-failed", "external"} ELSE Observed)
             /\ usable' \in BOOLEAN /\ step' = Route(pi', usable')
             /\ UNCHANGED <<computer, origin, privateGoals, triedPrivate>>
           /\ witness' = "look-again"
\* words: The Install Pi for Hobkin press owns only Pi. A failed attempt stays blocked, a package list stays at Pi.
\* code: ui/src/features/onboarding/PiPanel.tsx:104
InstallPrivate == /\ step = "pi" /\ pi = "missing" /\ triedPrivate' = TRUE
                  /\ pi' \in {"missing", "packages", "personal"} /\ step' = Route(pi', usable)
                  /\ UNCHANGED <<usable, computer, origin, privateGoals, witness>>
\* words: A separate press installs the offered packages or puts them off. Neither supplies an account.
\* code: ui/src/features/onboarding/PiPanel.tsx:226
ChoosePackages == /\ step = "pi" /\ pi = "packages" /\ pi' \in {"packages", "personal"}
                  /\ step' = Account(pi', usable) /\ UNCHANGED <<usable, computer, origin, privateGoals, triedPrivate, witness>>
\* words: Older hosts retain their combined repair path; it cannot start from a desktop command failure.
\* code: ui/src/features/onboarding/PiPanel.tsx:104
RepairLegacy == /\ step = "pi" /\ pi = "legacy-repair" /\ pi' \in {"legacy-repair", "personal"}
                /\ step' = Route(pi', usable) /\ UNCHANGED <<usable, computer, origin, privateGoals, triedPrivate>>
           /\ witness' = "repair-legacy"
\* words: The personal account panel accepts a usable model, not just an authentication attempt.
\* code: ui/src/features/onboarding/ConnectPanel.tsx:52
SignIn == /\ step = "connect" /\ usable' = TRUE /\ step' = "ready"
          /\ UNCHANGED <<pi, computer, origin, privateGoals, triedPrivate>>
           /\ witness' = "sign-in"
\* code: ui/src/features/onboarding/story.ts:864
OpenCommand == /\ step = "connect" \/ (step = "pi" /\ Blocked(pi))
               /\ origin' = step /\ step' = "command"
               /\ UNCHANGED <<pi, usable, computer, privateGoals, triedPrivate, witness>>
\* words: Back or an empty command restores the exact step, even if optional packages were put off.
\* code: ui/src/features/onboarding/Storyteller.tsx:770
Cancel == /\ step = "command" /\ step' = origin /\ origin' = "none"
          /\ UNCHANGED <<pi, usable, computer, privateGoals, triedPrivate>>
           /\ witness' = "cancel"
\* code: ui/src/features/onboarding/Storyteller.tsx:777
Submit == /\ step = "command" /\ step' = "testing"
          /\ UNCHANGED <<pi, usable, computer, origin, privateGoals, triedPrivate, witness>>
\* code: ui/src/features/onboarding/Storyteller.tsx:786
Refuse == /\ step = "testing" /\ step' = "command"
          /\ UNCHANGED <<pi, usable, computer, origin, privateGoals, triedPrivate>>
           /\ witness' = "refuse"
\* words: After LauncherAdmission validates a desktop command, the panel uses the read-back facts and catalog.
\* code: ui/src/features/onboarding/Storyteller.tsx:783
ReadBack == /\ step = "testing" /\ pi' \in {"external", "external-failed"} /\ usable' \in BOOLEAN
            /\ step' = Route(pi', usable') /\ origin' = "none" /\ UNCHANGED <<computer, privateGoals, triedPrivate>>
           /\ witness' = "read-back"
\* words: Collapse name, email and goal selection into the later privacy decision.
\* code: ui/src/features/onboarding/story.ts:642
Goals == /\ step = "ready" /\ privateGoals' \in BOOLEAN
         /\ step' = IF privateGoals' /\ computer = "unknown" THEN "privacy" ELSE "done"
         /\ UNCHANGED <<pi, usable, computer, origin, triedPrivate, witness>>

Next == Discover \/ Catalog \/ LookAgain \/ InstallPrivate \/ ChoosePackages \/ RepairLegacy \/ SignIn \/
        OpenCommand \/ Cancel \/ Submit \/ Refuse \/ ReadBack \/ Goals
Spec == Init /\ [][Next]_vars
TypeOK == /\ step \in {"check","pi","catalog","connect","command","testing","ready","privacy","done"}
          /\ pi \in Observed \cup {"pending"} /\ usable \in BOOLEAN /\ privateGoals \in BOOLEAN
          /\ computer \in {"unknown","work","personal"} /\ origin \in {"none","pi","connect"}
          /\ triedPrivate \in BOOLEAN /\ witness \in Witnesses
Safe == /\ TypeOK
        /\ (step \in {"command","testing"} <=> origin # "none")
        /\ (step = "connect" \/ origin = "connect" => Working(pi) /\ pi # "external" /\ ~usable)
        /\ (step = "catalog" => pi = "external" /\ ~usable)
        /\ (step \in {"ready","privacy","done"} => Working(pi) /\ usable)
        /\ (step = "privacy" => privateGoals /\ computer = "unknown")

THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Observed, Working, Witnesses
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, Next, vars, Discover, Catalog, LookAgain, InstallPrivate, ChoosePackages,
           RepairLegacy, SignIn, OpenCommand, Cancel, Submit, Refuse, ReadBack, Goals,
           Route, Account, Blocked, Observed, Working, Witnesses
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM OnlyByChoice == Safe /\ Next /\ origin = "none" /\ origin' # "none" => OpenCommand
BY SMT DEF Safe, Next, Discover, Catalog, LookAgain, InstallPrivate, ChoosePackages, RepairLegacy, SignIn,
           Cancel, Submit, Refuse, ReadBack, Goals
THEOREM NoExternalFallback == (LookAgain /\ pi = "external-failed") => pi' \in {"external-failed", "external"}
BY SMT DEF LookAgain
THEOREM SeparatePackageConsent == InstallPrivate /\ pi' = "packages" => step' = "pi"
BY SMT DEF InstallPrivate, Route
====
