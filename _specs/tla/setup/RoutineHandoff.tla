---- MODULE RoutineHandoff ----
\* models: ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/cards.ts ui/src/features/chat/chat-store.ts
\* words: One representative card, its current offer and the only send eligible for a hand-off retry.
EXTENDS TLAPS
VARIABLES offered, kept, opted, phase, outcome, sent, retried, sameVisit, edited
vars == <<offered, kept, opted, phase, outcome, sent, retried, sameVisit, edited>>
Init == /\ offered = FALSE /\ kept = FALSE /\ opted = FALSE /\ sent = FALSE
        /\ retried = FALSE /\ sameVisit = TRUE /\ edited = FALSE
        /\ phase = "goals" /\ outcome = "none"
\* A load, a change of goals or a return to the picker invalidates every absent mark.
\* code: ui/src/features/onboarding/Storyteller.tsx:521
Offer == /\ phase \in {"goals", "choice", "cards"}
         /\ offered' \in BOOLEAN /\ kept' \in BOOLEAN /\ (kept' => offered')
         /\ phase' = "choice" /\ opted' = FALSE /\ edited' = FALSE
         /\ UNCHANGED <<outcome, sent, retried, sameVisit>>
\* code: ui/src/features/onboarding/Storyteller.tsx:812
Choose == /\ phase = "choice" /\ offered /\ opted' = TRUE /\ phase' = "cards" /\ UNCHANGED edited
          /\ UNCHANGED <<offered, kept, outcome, sent, retried, sameVisit>>
\* code: ui/src/features/onboarding/Storyteller.tsx:1164
Toggle == /\ phase = "cards" /\ offered /\ kept' = ~kept /\ edited' = TRUE
          /\ UNCHANGED <<offered, opted, phase, outcome, sent, retried, sameVisit>>
\* code: ui/src/features/onboarding/Storyteller.tsx:454
Submit == /\ phase = "cards" /\ opted /\ kept /\ sent' = TRUE /\ phase' = "writing" /\ UNCHANGED edited
          /\ UNCHANGED <<offered, kept, opted, outcome, retried, sameVisit>>
\* code: ui/src/features/chat/chat-store.ts:241
Settle == /\ phase = "writing" /\ outcome' \in {"accepted", "unknown", "refused"}
          /\ phase' = "settled" /\ UNCHANGED edited /\ UNCHANGED <<offered, kept, opted, sent, retried, sameVisit>>
\* code: ui/src/features/onboarding/Storyteller.tsx:1016
Replace == /\ sameVisit /\ sent /\ phase # "end" /\ sameVisit' = FALSE /\ UNCHANGED edited
           /\ UNCHANGED <<offered, kept, opted, phase, outcome, sent, retried>>
\* The completed handoff retries a definite refusal independently of whether the first chat or a tour opens.
\* code: ui/src/features/onboarding/Storyteller.tsx:1023
Finish == /\ phase \in {"choice", "cards", "settled"} /\ phase' = "end" /\ UNCHANGED edited
          /\ retried' = (outcome = "refused" /\ sameVisit)
          /\ UNCHANGED <<offered, kept, opted, outcome, sent, sameVisit>>
Next == Offer \/ Choose \/ Toggle \/ Submit \/ Settle \/ Replace \/ Finish
Spec == Init /\ [][Next]_vars
Safe == /\ (kept => offered)
        /\ (sent => offered /\ opted /\ kept /\ phase \in {"writing", "settled", "end"})
        /\ (phase = "writing" => sent)
        /\ (outcome # "none" => sent)
        /\ (retried => outcome = "refused" /\ sent /\ sameVisit /\ phase = "end")
THEOREM Initial == Init => Safe
BY DEF Init, Safe
THEOREM Inductive == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Offer, Choose, Toggle, Submit, Settle, Replace, Finish, vars
THEOREM NoReplay == Spec => []Safe
BY Initial, Inductive, PTL DEF Spec
====
