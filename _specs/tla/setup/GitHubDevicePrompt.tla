---- MODULE GitHubDevicePrompt ----
\* models: host/src/setup/sign-in.ts
\* words: One gh attempt needs a complete code notice and GitHub's device page. Only a successful exit after that challenge starts git setup.
EXTENDS TLAPS
VARIABLES phase, notice, device, shown, setupGit
vars == <<phase, notice, device, shown, setupGit>>
Notices == {"none", "clipboard", "plain"}
Ready(n, d) == n \in {"clipboard", "plain"} /\ d
Init == /\ phase = "idle" /\ notice = "none" /\ device = FALSE /\ shown = FALSE /\ setupGit = FALSE

\* words: A replacement stops its predecessor first. Its buffers and receipt belong only to the new child.
\* code: host/src/setup/sign-in.ts:176
Start == /\ phase # "active" /\ phase' = "active"
         /\ notice' = "none" /\ device' = FALSE /\ shown' = FALSE /\ setupGit' = FALSE

\* words: Abstract a snapshot of complete stderr lines in the bounded buffer after any chunk. Partial, malformed or unrelated lines supply no evidence. Once shown, later output cannot change it.
\* code: host/src/setup/sign-in.ts:112
\* code: host/src/setup/sign-in.ts:229
Read == /\ phase = "active" /\ ~shown
        /\ notice' \in Notices /\ device' \in BOOLEAN
        /\ shown' = Ready(notice', device')
        /\ UNCHANGED <<phase, setupGit>>

\* words: A zero exit without a challenge rejects the prompt. Setup means starting setup-git, not succeeding or verifying an account.
\* code: host/src/setup/sign-in.ts:201
\* code: host/src/setup/sign-in.ts:242
Exit == /\ phase = "active" /\ phase' \in {"zero", "failure"}
        /\ setupGit' = (phase' = "zero" /\ shown)
        /\ UNCHANGED <<notice, device, shown>>

\* words: Cancel, timeout, replacement or close settles this attempt before signalling the child. A late exit for that record stutters.
\* code: host/src/setup/sign-in.ts:213
Stop == /\ phase = "active" /\ phase' = "stopped"
        /\ UNCHANGED <<notice, device, shown, setupGit>>

Next == Start \/ Read \/ Exit \/ Stop
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"idle", "active", "zero", "failure", "stopped"}
          /\ notice \in Notices /\ device \in BOOLEAN /\ shown \in BOOLEAN /\ setupGit \in BOOLEAN
Safe == /\ TypeOK /\ (shown <=> (notice # "none" /\ device))
        /\ (setupGit <=> (phase = "zero" /\ shown))

THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Notices
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, vars, Next, Start, Read, Exit, Stop, Ready, Notices
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM NoEarlySetup == Safe /\ Next /\ ~setupGit /\ setupGit' => Exit /\ shown /\ device /\ notice # "none"
BY SMT DEF Safe, Next, Start, Read, Exit, Stop
====
