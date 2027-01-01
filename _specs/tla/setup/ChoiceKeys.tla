---- MODULE ChoiceKeys ----
\* models: ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/Choices.tsx ui/src/features/onboarding/tale-keys.ts
\* words: Each visit owns its keyboard highlight. Focus may fall to the page between any two presses.
EXTENDS Naturals, TLAPS
VARIABLES visit, stamp, side, focus, picked, saved
vars == <<visit, stamp, side, focus, picked, saved>>
Sides == {"left", "right"}
Choices == Sides \cup {"none"}
\* Four consecutive visits stand for sound, whose Mac, routine setup and telemetry.
\* Every new visit has a distinct identity, including a return to a previous question.
Reached == IF stamp = visit THEN side ELSE "none"
Init == /\ visit = 1 /\ stamp = 0 /\ side = "none" /\ focus = "dialog"
        /\ picked = "none" /\ saved = "none"

\* code: ui/src/features/onboarding/Storyteller.tsx:1038
\* words: An arrow sets only the cursor. The Mac may or may not move focus.
Arrow == /\ picked = "none" /\ focus # "other"
         /\ stamp' = visit /\ side' \in Sides /\ focus' \in {"button", "dialog", "page"}
         /\ UNCHANGED <<visit, picked, saved>>

\* code: ui/src/features/onboarding/Choices.tsx:149
\* words: A blur with no new control preserves the selection.
Lost == /\ focus \in {"button", "dialog"} /\ focus' = "page"
        /\ UNCHANGED <<visit, stamp, side, picked, saved>>

\* code: ui/src/features/onboarding/Storyteller.tsx:1063
\* words: Tab or focusing a different control gives that control its own Enter.
Leave == /\ focus' = "other" /\ stamp' = 0 /\ side' = "none" /\ picked = "none"
         /\ UNCHANGED <<visit, picked, saved>>

\* code: ui/src/features/onboarding/Storyteller.tsx:1043
\* words: Only a fresh, unmodified confirmation clicks an enabled answer. Ignored keys stutter.
Confirm == /\ focus # "other" /\ Reached \in Sides /\ picked = "none"
           /\ picked' = Reached /\ UNCHANGED <<visit, stamp, side, focus, saved>>

\* code: ui/src/features/onboarding/Storyteller.tsx:664
\* words: The animation delivers the answer to its original visit only. Navigation without a pick
\* saves nothing. A retained cursor from either route is stale on arrival.
NextVisit == /\ visit < 4 /\ visit' = visit + 1 /\ saved' = picked
             /\ picked' = "none" /\ focus' = "dialog" /\ UNCHANGED <<stamp, side>>

Next == Arrow \/ Lost \/ Leave \/ Confirm \/ NextVisit
Spec == Init /\ [][Next]_vars
Safe == /\ visit \in 1..4 /\ stamp \in 0..visit /\ side \in Choices /\ (stamp = 0 <=> side = "none")
        /\ focus \in {"dialog", "button", "page", "other"} /\ picked \in Choices /\ saved \in Choices
        /\ (focus = "other" => Reached = "none")
        /\ (picked # "none" => stamp = visit /\ picked = side)
        /\ (stamp # visit => Reached = "none" /\ picked = "none")

THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, Reached, Choices, Sides
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Arrow, Lost, Leave, Confirm, NextVisit, vars, Reached, Choices, Sides
THEOREM AnswerSource == Safe /\ Next /\ saved' # "none" /\ visit' # visit
                       => stamp = visit /\ saved' = side /\ Reached' = "none"
BY SMT DEF Safe, Next, Arrow, Lost, Leave, Confirm, NextVisit, Reached
THEOREM Preserved == Spec => []Safe
BY InitialSafety, Step, PTL DEF Spec
====
