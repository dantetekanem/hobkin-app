---- MODULE BrowserSidebar ----
EXTENDS Integers, TLAPS
\* models: ui/src/app/Frame.tsx ui/src/app/chat-back.ts ui/src/app/view-store.ts ui/src/app/Canvas.tsx
\* words: One projection of the visible chat, agent pages and browser, including restored widths.
VARIABLES page, window, chat, edge, painted, room, pane
vars == <<page, window, chat, edge, painted, room, pane>>
Pages == {"ordinary","mainBrowser","manual","agentBrowser","gridBrowser","covered","review"}
Main == {"mainBrowser","manual"}
Agents == {"agentBrowser","gridBrowser"}
Windows == {1100,1224,1225,1450,1570,1900,5120}
Chats == {360,460,720}
Rail(w) == (w+25) \div 50
Min(a,b) == IF a < b THEN a ELSE b
Max(a,b) == IF a > b THEN a ELSE b
Cap(w) == Min(1200,w)
Left(p,w,c,n) ==
  CASE p = "covered" -> 0
    [] p = "ordinary" -> c+10
    [] p = "mainBrowser" -> Max(Rail(w),w-1200)
    [] p = "manual" -> Max(370,w-Cap(n))
    [] OTHER -> Rail(w)
Init == /\ page = "ordinary" /\ window = 1450 /\ chat = 460
        /\ edge = 470 /\ painted = 460 /\ room = 980 /\ pane = 0
\* words: The requested width is the available split after grid or single-agent minima, or a saved main width.
\* code: ui/src/app/Frame.tsx:81
Observe == \E p \in Pages, w \in Windows, c \in Chats, n \in {320,960,1200,2800} :
  LET left == Left(p,w,c,n) IN
    /\ page' = p /\ window' = w /\ chat' = c /\ edge' = left
    /\ painted' = IF p = "ordinary" THEN c ELSE IF p \in Main /\ left >= 370 THEN left-10 ELSE left
    /\ room' = w-left
    /\ pane' = IF p \in Main THEN w-left ELSE IF p \in Agents THEN Cap(Min(n,w-left-300)) ELSE 0
\* words: The browser fits its room. Main chat meets the pane or divider; agents keep all remaining space.
Safe == /\ window \in Windows /\ chat \in Chats /\ page \in Pages
        /\ painted >= 0 /\ painted <= edge /\ room+edge = window
        /\ pane >= 0 /\ pane <= 1200 /\ pane <= room
        /\ (page \in Main => pane = room /\ edge-painted \in {0,10})
        /\ (page \in Agents => room-pane >= 300)
        /\ (page \in Agents \cup {"review"} => edge = Rail(window) /\ painted = edge)
        /\ (page = "ordinary" => painted = chat)
        /\ (page = "covered" => painted = 0)
Spec == Init /\ [][Observe]_vars
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Pages, Windows, Chats, Main, Agents, Rail
THEOREM Step == Safe /\ [Observe]_vars => Safe'
BY SMT DEF Safe, Observe, Left, Pages, Windows, Chats, Main, Agents, Rail, Cap, Min, Max, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
