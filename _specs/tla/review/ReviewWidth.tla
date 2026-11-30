---- MODULE ReviewWidth ----
\* models: ui/src/app/view-store.ts
EXTENDS Integers, TLC, TLAPS
VARIABLES growth, chat, window, engaged
vars == <<growth, chat, window, engaged>>
\* words: Representative window widths are multiples of fifty, so two percent is integral.
Windows == {1250, 1450, 1900}
\* words: Representative supported chat widths.
Chats == {360, 460, 720}
\* words: An engaged review leaves two percent visible; otherwise it leaves the chat alone.
Width(w, c, e) == IF e THEN c + 10 - (w \div 50) ELSE 0
\* words: Start with an ordinary disengaged review.
Init == /\ window = 1450 /\ chat = 460 /\ engaged = FALSE /\ growth = 0
\* code: ui/src/app/view-store.ts:27
\* words: Resize or change attention and recompute the canvas growth.
Observe == \E w \in Windows, c \in Chats, e \in BOOLEAN:
  /\ window' = w /\ chat' = c /\ engaged' = e /\ growth' = Width(w,c,e)
\* words: The engaged review leaves exactly two percent and never fully covers the chat.
Safe == /\ window \in Windows /\ chat \in Chats /\ engaged \in BOOLEAN
        /\ IF engaged THEN /\ chat + 10 - growth = window \div 50 /\ growth < chat
                      ELSE growth = 0
Spec == Init /\ [][Observe]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Windows, Chats
THEOREM StepSafety == Safe /\ [Observe]_vars => Safe'
BY DEF Safe, Observe, Width, Windows, Chats, vars
====
