---- MODULE FirstVisit ----
\* models: ui/src/features/onboarding/welcome.ts ui/src/features/onboarding/Storyteller.tsx ui/src/app/Trail.tsx ui/src/features/chat/Composer.tsx
\* words: Only a fresh installation can offer a short lesson. A replay, prior conversation or changed host cannot supply a setup suggestion.
EXTENDS TLAPS
VARIABLES fresh, history, offered, sameChat, editing, suggested, dismissed
vars == <<fresh, history, offered, sameChat, editing, suggested, dismissed>>

Init == /\ fresh \in BOOLEAN /\ history \in {"empty", "routine", "existing"}
        /\ offered = FALSE /\ sameChat = TRUE /\ editing = FALSE /\ suggested = FALSE /\ dismissed = FALSE
\* code: ui/src/features/onboarding/Storyteller.tsx:1010
Handoff == /\ ~offered /\ ~suggested /\ ~dismissed /\ sameChat
           /\ offered' = (fresh /\ history # "existing")
           /\ fresh' = fresh /\ UNCHANGED <<history, sameChat, editing, suggested, dismissed>>
\* code: ui/src/features/onboarding/welcome.ts:20
Move == /\ sameChat /\ sameChat' = FALSE
        /\ UNCHANGED <<fresh, history, offered, editing, suggested, dismissed>>
\* code: ui/src/features/chat/Composer.tsx:130
Write == /\ editing' = ~editing
         /\ UNCHANGED <<fresh, history, offered, sameChat, suggested, dismissed>>
\* code: ui/src/features/chat/Composer.tsx:133
Choose == /\ offered /\ sameChat /\ ~editing /\ offered' = FALSE
          /\ suggested' = TRUE /\ editing' = TRUE
          /\ UNCHANGED <<fresh, history, sameChat, dismissed>>
\* code: ui/src/features/chat/Composer.tsx:139
Dismiss == /\ offered /\ sameChat /\ offered' = FALSE /\ dismissed' = TRUE
           /\ UNCHANGED <<fresh, history, sameChat, editing, suggested>>
Next == Handoff \/ Move \/ Write \/ Choose \/ Dismiss
Spec == Init /\ [][Next]_vars
Safe == /\ offered => (fresh /\ history # "existing" /\ ~suggested /\ ~dismissed)
        /\ suggested => (fresh /\ history # "existing" /\ ~dismissed /\ ~offered)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Handoff, Move, Write, Choose, Dismiss, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
