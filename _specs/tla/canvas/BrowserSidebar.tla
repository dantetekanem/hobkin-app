---- MODULE BrowserSidebar ----
EXTENDS Integers, TLAPS
\* models: ui/src/app/Frame.tsx ui/src/app/chat-back.ts ui/src/app/view-store.ts ui/src/app/Canvas.tsx
\* words: The frame projects a single render of the active page, including a restored split, before refs attach.
VARIABLES page, window, chat, edge, painted, room
vars == <<page, window, chat, edge, painted, room>>
Pages == {"ordinary","mainBrowser","agentBrowser","gridBrowser","covered","review"}
Browsers == {"mainBrowser","agentBrowser","gridBrowser"}
Windows == {1250,1450,1900}
Chats == {360,460,720}
Growth(p,w,c) == IF p = "covered" THEN c+10
                  ELSE IF p \in Browsers \cup {"review"} THEN c+10-(w \div 50) ELSE 0
Init == /\ page = "ordinary" /\ window = 1450 /\ chat = 460
        /\ edge = 470 /\ painted = 460 /\ room = 980
\* words: A new owner, a change of attention, sign-in, a close or a resize updates both panes together.
\* code: ui/src/app/Frame.tsx:81
Observe == \E p \in Pages, w \in Windows, c \in Chats :
  LET left == c+10-Growth(p,w,c) IN
    /\ page' = p /\ window' = w /\ chat' = c /\ edge' = left
    /\ painted' = IF p = "covered" THEN 0 ELSE IF p = "ordinary" THEN c ELSE left
    /\ room' = w-left
\* words: No underlying conversation paints past the left edge. Browsers and reviews leave the same strip.
Safe == /\ window \in Windows /\ chat \in Chats /\ page \in Pages
        /\ painted >= 0 /\ painted <= edge /\ room+edge = window
        /\ (page \in Browsers => edge = window \div 50 /\ painted = edge)
        /\ (page = "ordinary" => painted = chat)
        /\ (page = "covered" => painted = 0)
Spec == Init /\ [][Observe]_vars
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Pages, Windows, Chats, Browsers
THEOREM Step == Safe /\ [Observe]_vars => Safe'
BY SMT DEF Safe, Observe, Growth, Pages, Windows, Chats, Browsers, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
