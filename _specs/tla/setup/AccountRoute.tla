---- MODULE AccountRoute ----
\* models: ui/src/features/onboarding/story.ts ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/ConnectPanel.tsx ui/src/features/onboarding/PiPanel.tsx
\* words: A live setup checks Pi before sign-in. Only an explicit choice opens the company command, never a remembered computer type.
EXTENDS TLAPS
VARIABLES step, pi, usable, computer, origin, privateGoals
vars == <<step, pi, usable, computer, origin, privateGoals>>
Observed == {"missing", "outdated", "packages", "ready"}
Working(p) == p \in {"packages", "ready"}
Account(ok) == IF ok THEN "ready" ELSE "connect"
Route(p, ok) == IF p = "ready" THEN Account(ok) ELSE "pi"

Init == /\ step = "check" /\ pi = "pending" /\ usable = FALSE
        /\ computer \in {"unknown", "work", "personal"}
        /\ origin = "none" /\ privateGoals = FALSE

\* words: A failed read stays pending. A completed check, including a retry, routes on the observed facts alone.
\* code: ui/src/features/onboarding/story.ts:667
Discover == /\ step = "check" /\ pi' \in Observed /\ usable' \in BOOLEAN
            /\ step' = Route(pi', usable') /\ UNCHANGED <<computer, origin, privateGoals>>
\* words: Repair Pi or put off optional packages. Neither choice supplies an account.
\* code: ui/src/features/onboarding/PiPanel.tsx:108
Repair == /\ step = "pi" /\ pi' \in Observed
          /\ step' = IF Working(pi') THEN Account(usable) ELSE "pi"
          /\ UNCHANGED <<usable, computer, origin, privateGoals>>
\* words: The account panel accepts a usable model, not just an authentication attempt.
\* code: ui/src/features/onboarding/ConnectPanel.tsx:52
SignIn == /\ step = "connect" /\ usable' = TRUE /\ step' = "ready"
          /\ UNCHANGED <<pi, computer, origin, privateGoals>>
\* code: ui/src/features/onboarding/story.ts:841
OpenCommand == /\ step = "connect" \/ (step = "pi" /\ ~Working(pi))
               /\ origin' = step /\ step' = "command"
               /\ UNCHANGED <<pi, usable, computer, privateGoals>>
\* words: Back or an empty command restores the exact step, even if optional packages were put off.
\* code: ui/src/features/onboarding/Storyteller.tsx:770
Cancel == /\ step = "command" /\ step' = origin /\ origin' = "none"
          /\ UNCHANGED <<pi, usable, computer, privateGoals>>
\* code: ui/src/features/onboarding/Storyteller.tsx:777
Submit == /\ step = "command" /\ step' = "testing"
          /\ UNCHANGED <<pi, usable, computer, origin, privateGoals>>
\* code: ui/src/features/onboarding/Storyteller.tsx:786
Refuse == /\ step = "testing" /\ step' = "command"
          /\ UNCHANGED <<pi, usable, computer, origin, privateGoals>>
\* words: After LauncherAdmission validates the command, use the returned Pi status and refreshed catalog, not the previous panel.
\* code: ui/src/features/onboarding/Storyteller.tsx:783
ReadBack == /\ step = "testing" /\ pi' \in Observed /\ usable' \in BOOLEAN
            /\ step' = IF Working(pi') THEN Account(usable') ELSE "pi"
            /\ origin' = "none" /\ UNCHANGED <<computer, privateGoals>>
\* words: Collapse name, email and goal selection into the later privacy decision.
\* code: ui/src/features/onboarding/story.ts:621
Goals == /\ step = "ready" /\ privateGoals' \in BOOLEAN
         /\ step' = IF privateGoals' /\ computer = "unknown" THEN "privacy" ELSE "done"
         /\ UNCHANGED <<pi, usable, computer, origin>>

Next == Discover \/ Repair \/ SignIn \/ OpenCommand \/ Cancel \/ Submit \/ Refuse \/ ReadBack \/ Goals
Spec == Init /\ [][Next]_vars
TypeOK == /\ step \in {"check","pi","connect","command","testing","ready","privacy","done"}
          /\ pi \in Observed \cup {"pending"} /\ usable \in BOOLEAN /\ privateGoals \in BOOLEAN
          /\ computer \in {"unknown","work","personal"} /\ origin \in {"none","pi","connect"}
Safe == /\ TypeOK
        /\ (step \in {"command","testing"} <=> origin # "none")
        /\ (step = "connect" \/ origin = "connect" => Working(pi) /\ ~usable)
        /\ (step \in {"ready","privacy","done"} => Working(pi) /\ usable)
        /\ (step = "privacy" => privateGoals /\ computer = "unknown")

THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Observed, Working
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, Next, vars, Discover, Repair, SignIn, OpenCommand, Cancel, Submit,
           Refuse, ReadBack, Goals, Route, Account, Observed, Working
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM OnlyByChoice == Safe /\ Next /\ origin = "none" /\ origin' # "none" => OpenCommand
BY SMT DEF Safe, Next, Discover, Repair, SignIn, Cancel, Submit, Refuse, ReadBack, Goals
THEOREM NoFalseRepair == Repair /\ ~Working(pi') => step' = "pi"
BY SMT DEF Repair
THEOREM CheckNeverAsks == Discover => (step' = "pi" \/ step' = "connect" \/ step' = "ready")
BY SMT DEF Discover, Route, Account
====
