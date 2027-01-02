---- MODULE PiRecovery ----
\* models: ui/src/features/chat/availability.ts ui/src/features/signin/connect.ts ui/src/features/signin/SignInScreen.tsx host/src/pi/desktop.ts host/src/host.ts
\* words: A returning user's connection screen can repair a missing Pi without covering Settings or authorizing an install from a failed launcher.
EXTENDS TLAPS

\* One host, one recovery request. PrivatePiInstall models the filesystem transaction and joined presses.
VARIABLES page, catalog, request, consent, checkedMissing
vars == <<page, catalog, request, consent, checkedMissing>>
Results == {"missing", "blocked", "providers", "usable"}
\* code: ui/src/features/chat/availability.ts:13
Covered == page = "home" /\ catalog \in {"missing", "blocked", "providers", "signing-in", "note"}
\* code: ui/src/features/signin/connect.ts:62
Repair == Covered /\ catalog \in {"missing", "blocked"}
CanInstall == Repair /\ catalog = "missing" /\ request = "idle"

Init == /\ page = "home" /\ catalog = "loading"
        /\ request = "idle" /\ consent = FALSE /\ checkedMissing = FALSE

\* code: host/src/pi/desktop.ts:121
\* words: The host distinguishes a missing Pi from a command unable to list models.
Observe == /\ request = "idle" /\ catalog' \in Results \cup {"signing-in", "note"}
           /\ UNCHANGED <<page, request, consent, checkedMissing>>

\* code: ui/src/features/chat/availability.ts:13
\* words: Settings and its subpages remain reachable even during repair and sign-in.
Settings == /\ page' \in {"settings", "subpage"}
            /\ UNCHANGED <<catalog, request, consent, checkedMissing>>

\* code: ui/src/features/settings/UpdateModels.tsx:44
\* words: Return to the connection screen without starting a command.
Return == /\ page # "home" /\ page' = "home"
          /\ UNCHANGED <<catalog, request, consent, checkedMissing>>

\* code: ui/src/features/signin/SignInScreen.tsx:77
\* words: Look again can refresh discovery, but it does not request an install.
Look == /\ Repair /\ request = "idle" /\ request' = "checking"
        /\ UNCHANGED <<page, catalog, consent, checkedMissing>>

\* code: ui/src/features/signin/SignInScreen.tsx:74
\* words: A press on the missing-Pi offer is the only route to the install command.
Press == /\ CanInstall /\ request' = "requested" /\ consent' = TRUE
         /\ UNCHANGED <<page, catalog, checkedMissing>>

\* code: host/src/pi/desktop.ts:142
\* words: Only a fresh check finding no command or local copy admits the download.
Admit == /\ request = "requested" /\ request' = "installing" /\ checkedMissing' = TRUE
         /\ UNCHANGED <<page, catalog, consent>>

\* code: host/src/host.ts:1841
\* words: A competing Pi, a refusal or an install failure ends the request, allowing a new check.
Refused == /\ request \in {"requested", "installing"} /\ request' = "idle"
           /\ consent' = FALSE /\ checkedMissing' = FALSE /\ UNCHANGED <<page, catalog>>

\* code: host/src/host.ts:1487
\* words: Only the refreshed catalog can restore an account. The install alone promises no usable model.
Refresh == /\ request \in {"installing", "checking"} /\ catalog' \in Results
           /\ request' = "idle" /\ consent' = FALSE /\ checkedMissing' = FALSE /\ UNCHANGED page

Next == Observe \/ Settings \/ Return \/ Look \/ Press \/ Admit \/ Refused \/ Refresh
Spec == Init /\ [][Next]_vars

Accessible == page \in {"settings", "subpage"} => ~Covered
RecoveryOffered == (page = "home" /\ catalog = "missing" /\ request = "idle") => CanInstall
ConsentOnly == /\ (request \in {"requested","installing"} => consent /\ catalog = "missing")
               /\ (request = "installing" => checkedMissing)
               /\ (request \in {"idle", "checking"} => ~consent /\ ~checkedMissing)
Safe == Accessible /\ RecoveryOffered /\ ConsentOnly

THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Accessible, RecoveryOffered, ConsentOnly, CanInstall, Repair, Covered
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Accessible, RecoveryOffered, ConsentOnly, CanInstall, Repair, Covered,
           Next, Observe, Settings, Return, Look, Press, Admit, Refused, Refresh, Results, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
