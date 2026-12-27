---- MODULE ProgramAttempt ----
\* models: host/src/setup/sign-in.ts ui/src/features/onboarding/NeedsReview.tsx
\* words: One program, two attempts. Receipts outlive exit; stale requests cannot target the next attempt.
EXTENDS TLAPS
VARIABLES owner, phase, pasted, setup, receipt, stale, escalated
vars == <<owner, phase, pasted, setup, receipt, stale, escalated>>
Init == /\ owner = "first" /\ phase = "starting" /\ pasted = FALSE /\ setup = FALSE
        /\ receipt = FALSE /\ stale = FALSE /\ escalated = FALSE
\* code: host/src/setup/sign-in.ts:203
Prompt == /\ phase = "starting" /\ phase' = "prompt"
          /\ UNCHANGED <<owner, pasted, setup, receipt, stale, escalated>>
\* code: host/src/setup/sign-in.ts:222
Paste == /\ phase = "prompt" /\ pasted' = TRUE
         /\ UNCHANGED <<owner, phase, setup, receipt, stale, escalated>>
\* code: host/src/setup/sign-in.ts:180
Stop == /\ phase \in {"starting", "prompt"} /\ phase' = "cancelled" /\ receipt' = TRUE
        /\ UNCHANGED <<owner, pasted, setup, stale, escalated>>
\* code: host/src/setup/sign-in.ts:181
Escalate == /\ phase = "cancelled" /\ escalated' = TRUE
            /\ UNCHANGED <<owner, phase, pasted, setup, receipt, stale>>
\* code: host/src/setup/sign-in.ts:208
Success == /\ phase \in {"starting", "prompt"} /\ phase' = "done" /\ setup' = TRUE /\ receipt' = TRUE
           /\ UNCHANGED <<owner, pasted, stale, escalated>>
\* code: host/src/setup/sign-in.ts:189
Replace == /\ owner = "first" /\ phase \in {"cancelled", "done"}
           /\ owner' = "second" /\ phase' = "starting" /\ pasted' = FALSE /\ setup' = FALSE
           /\ receipt' = FALSE /\ stale' = FALSE /\ escalated' = FALSE
\* A late exit or stale caller changes only this history marker.
\* code: host/src/setup/sign-in.ts:217
Late == /\ owner = "second" /\ stale' = TRUE
        /\ UNCHANGED <<owner, phase, pasted, setup, receipt, escalated>>
Next == Prompt \/ Paste \/ Stop \/ Escalate \/ Success \/ Replace \/ Late
Spec == Init /\ [][Next]_vars
Safe == /\ (receipt <=> phase \in {"cancelled", "done"})
        /\ (setup => phase = "done") /\ (escalated => phase = "cancelled")
        /\ (phase = "starting" => ~pasted)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Prompt, Paste, Stop, Escalate, Success, Replace, Late, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
