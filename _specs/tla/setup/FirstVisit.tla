---- MODULE FirstVisit ----
\* models: ui/src/features/onboarding/welcome.ts ui/src/features/onboarding/Storyteller.tsx ui/src/features/chat/Composer.tsx ui/src/features/tiers/use-host-tiers.ts ui/src/features/tiers/store.ts ui/src/features/onboarding/store.ts ui/src/features/tiers/TiersLightbox.tsx
\* words: Only a new chat receives the first-visit comparison. Later usable accounts are modeled separately in ProfileOffer.
EXTENDS TLAPS
VARIABLES fresh, history, handed, sameChat, draft, choice, read
vars == <<fresh, history, handed, sameChat, draft, choice, read>>

\* words: An existing draft can precede setup. A single message from setup itself is not a prior conversation.
Init == /\ fresh \in BOOLEAN /\ history \in {"empty", "routine", "existing"}
        /\ handed = FALSE /\ sameChat = TRUE /\ draft \in {"empty", "busy"}
        /\ choice = "none" /\ read \in {"saving", "none"}
Eligible == fresh /\ history # "existing"
Visible == handed /\ Eligible /\ sameChat /\ draft = "empty" /\ choice = "none" /\ read # "preview"

\* words: The handoff itself never writes to chat.
\* code: ui/src/features/onboarding/Storyteller.tsx:1104
Handoff == /\ ~handed /\ sameChat /\ handed' = TRUE
           /\ UNCHANGED <<fresh, history, sameChat, draft, choice, read>>
\* words: A skip may finish the story before the first settings save settles.
\* code: ui/src/features/onboarding/Storyteller.tsx:279
Settle == /\ read = "saving" /\ read' = "none"
          /\ UNCHANGED <<fresh, history, handed, sameChat, draft, choice>>
\* words: The model editor loads once, after setup and the save.
\* code: ui/src/features/tiers/use-host-tiers.ts:24
Read == /\ handed /\ read = "none" /\ read' = "pending"
        /\ UNCHANGED <<fresh, history, handed, sameChat, draft, choice>>
\* words: An answer belongs only to the connection that asked.
\* words: "available" requires a live lead, the selected Teams extension's support and no saved team.
\* code: ui/src/features/tiers/store.ts:55
Receive == /\ read = "pending" /\ read' \in {"saved", "unset", "available", "unsupported"}
           /\ UNCHANGED <<fresh, history, handed, sameChat, draft, choice>>
\* words: A new user message ends the welcome, but does not invalidate the editor's read.
\* code: ui/src/features/onboarding/welcome.ts:33
Message == /\ handed /\ sameChat /\ sameChat' = FALSE
           /\ UNCHANGED <<fresh, history, handed, draft, choice, read>>
\* words: Changing the connection ends the welcome and abandons the old settings read.
\* code: ui/src/features/onboarding/welcome.ts:33
Move == /\ read # "stale" /\ sameChat' = FALSE /\ read' = "stale"
        /\ UNCHANGED <<fresh, history, handed, draft, choice>>
\* words: Text, attachments, pending context or a busy chat can occupy the input. Clearing it never renews a consumed offer.
\* code: ui/src/features/chat/Composer.tsx:141
Edit == /\ draft' \in {"empty", "busy"}
        /\ UNCHANGED <<fresh, history, handed, sameChat, choice, read>>
\* words: Only the user's click copies a Light, Balanced and Heavy comparison question. Sending stays separate.
\* code: ui/src/features/chat/Composer.tsx:166
Choose == /\ Visible /\ choice' = "taken" /\ draft' = "suggestion"
          /\ UNCHANGED <<fresh, history, handed, sameChat, read>>
\* words: Dismissing leaves chat alone.
\* code: ui/src/features/chat/Composer.tsx:144
Dismiss == /\ Visible /\ choice' = "dismissed"
           /\ UNCHANGED <<fresh, history, handed, sameChat, draft, read>>

\* words: Opening a preview does not consume the editable question. A changed host closes it (Move).
\* code: ui/src/features/chat/Composer.tsx:163
\* code: ui/src/features/tiers/TiersLightbox.tsx:226
Preview == /\ Visible /\ read = "available" /\ read' = "preview"
           /\ UNCHANGED <<fresh, history, handed, sameChat, draft, choice>>
\* words: Only an explicit Apply can save. Cancel leaves the current team unset.
\* code: ui/src/features/tiers/TiersLightbox.tsx:256
FinishTeam == /\ read = "preview" /\ read' \in {"available", "saved"}
              /\ UNCHANGED <<fresh, history, handed, sameChat, draft, choice>>
Next == Handoff \/ Settle \/ Read \/ Receive \/ Message \/ Move \/ Edit \/ Choose \/ Dismiss \/ Preview \/ FinishTeam
Spec == Init /\ [][Next]_vars
Safe == /\ choice # "none" => (handed /\ Eligible)
        /\ draft = "suggestion" => choice = "taken"
        /\ read \in {"pending", "saved", "unset", "available", "preview", "unsupported"} => handed
        /\ read = "preview" => (Eligible /\ choice = "none")
        /\ read = "stale" => ~sameChat
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Handoff, Settle, Read, Receive, Message, Move, Edit, Choose, Dismiss, Preview, FinishTeam, Eligible, Visible, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM EmptyOnly == Choose => (sameChat /\ draft = "empty" /\ choice = "none" /\ UNCHANGED history)
BY SMT DEF Choose, Visible
THEOREM NeverReplace == (Handoff \/ Dismiss \/ Preview \/ FinishTeam) => UNCHANGED <<draft, history>>
BY SMT DEF Handoff, Dismiss, Preview, FinishTeam
THEOREM CurrentOnly == Preview => (Visible /\ read = "available" /\ UNCHANGED choice)
BY SMT DEF Preview
THEOREM Abandon == Move /\ read = "preview" => (read' = "stale" /\ ~sameChat')
BY SMT DEF Move
THEOREM Once == choice # "none" /\ [Next]_vars => UNCHANGED choice
BY SMT DEF Next, Handoff, Settle, Read, Receive, Message, Move, Edit, Choose, Dismiss, Preview, FinishTeam, Visible, vars
====
