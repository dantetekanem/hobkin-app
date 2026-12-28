---- MODULE FirstVisit ----
\* models: ui/src/features/onboarding/welcome.ts ui/src/features/onboarding/Storyteller.tsx ui/src/features/chat/Composer.tsx ui/src/features/onboarding/SetupChoices.tsx ui/src/features/tiers/use-host-tiers.ts ui/src/features/tiers/store.ts ui/src/features/onboarding/store.ts
\* words: Only a new installation offers local shortcuts. A saved assignment is shown only for the same connection. Opening settings never edits a message.
EXTENDS TLAPS
VARIABLES fresh, history, handed, sameChat, editing, dismissed, opened, read
vars == <<fresh, history, handed, sameChat, editing, dismissed, opened, read>>

Init == /\ fresh \in BOOLEAN /\ history \in {"empty", "routine", "existing"}
        /\ handed = FALSE /\ sameChat = TRUE /\ editing = FALSE
        /\ dismissed = FALSE /\ opened = "none" /\ read \in {"saving", "none"}
Eligible == fresh /\ history # "existing"
Visible == handed /\ Eligible /\ sameChat /\ ~editing /\ ~dismissed
\* code: ui/src/features/onboarding/Storyteller.tsx:1015
Handoff == /\ ~handed /\ sameChat /\ handed' = TRUE
           /\ UNCHANGED <<fresh, history, sameChat, editing, dismissed, opened, read>>
\* The user can skip before the defaults have finished saving. Either order of Settle and Handoff is possible.
\* code: ui/src/features/onboarding/Storyteller.tsx:255
Settle == /\ read = "saving" /\ read' = "none"
          /\ UNCHANGED <<fresh, history, handed, sameChat, editing, dismissed, opened>>
\* code: ui/src/features/tiers/use-host-tiers.ts:24
Read == /\ handed /\ sameChat /\ read = "none" /\ read' = "pending"
        /\ UNCHANGED <<fresh, history, handed, sameChat, editing, dismissed, opened>>
\* code: ui/src/features/tiers/store.ts:52
Receive == /\ read = "pending" /\ sameChat /\ read' \in {"saved", "unset"}
           /\ UNCHANGED <<fresh, history, handed, sameChat, editing, dismissed, opened>>
\* code: ui/src/features/onboarding/welcome.ts:20
Move == /\ sameChat /\ sameChat' = FALSE /\ read' = "stale"
        /\ UNCHANGED <<fresh, history, handed, editing, dismissed, opened>>
\* code: ui/src/features/chat/Composer.tsx:154
Write == /\ editing' = ~editing
         /\ UNCHANGED <<fresh, history, handed, sameChat, dismissed, opened, read>>
\* code: ui/src/features/chat/Composer.tsx:56
Choose == /\ Visible /\ (opened' = "theme" \/ (read = "saved" /\ opened' = "models"))
          /\ UNCHANGED <<fresh, history, handed, sameChat, editing, dismissed, read>>
\* code: ui/src/features/chat/Composer.tsx:156
Dismiss == /\ Visible /\ dismissed' = TRUE
           /\ UNCHANGED <<fresh, history, handed, sameChat, editing, opened, read>>
Next == Handoff \/ Settle \/ Read \/ Receive \/ Move \/ Write \/ Choose \/ Dismiss
Spec == Init /\ [][Next]_vars
Safe == /\ (opened # "none" \/ dismissed) => (handed /\ Eligible)
        /\ read \in {"pending", "saved"} => (handed /\ sameChat)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Handoff, Settle, Read, Receive, Move, Write, Choose, Dismiss, Eligible, Visible, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM NoSample == Choose /\ opened' = "models" => read = "saved"
BY SMT DEF Choose
THEOREM NoDraft == Choose => UNCHANGED editing
BY SMT DEF Choose
====
