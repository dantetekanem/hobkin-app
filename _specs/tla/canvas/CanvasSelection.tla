---- MODULE CanvasSelection ----
\* models: ui/src/features/canvas-panel/LiveDrawing.tsx
\* words: Words selected in a drawing reach the window's selection menu in messages from the drawing's frames, and the menu shows, follows and lets them go.
EXTENDS Naturals, TLAPS

\* Frames are numbered as LiveDrawing numbers them: a fresh frame takes the next number and is never an older one again.
\* The messages on their way from a frame are kept as how many there are and the kind of the last one. The window's
\* rule depends only on the kind of each message as it arrives, and the head of a longer queue may be any kind here,
\* which covers every order the frame could have sent them in.
CONSTANTS MaxFrame, MaxQueue, None

ASSUME Bounds == MaxFrame \in Nat /\ MaxQueue \in Nat /\ MaxQueue >= 1
ASSUME NoneIsNoFrame == None \notin 0..MaxFrame

Frames == 0..MaxFrame
Kinds == {"offer", "move", "withdraw"}

VARIABLES
    selected, \* selected[f]: words are selected in frame f
    offered,  \* offered[f]: f's runtime told the window of them and has not withdrawn them (`offered` in runtime.js)
    pending,  \* pending[f]: messages from f the window has not heard yet
    last,     \* last[f]: the kind of the last of them
    unsel,    \* unsel[f]: the window's unselect is on its way to f
    front,    \* the frame on screen
    leaving,  \* frames a fresh one replaced, whose withdrawal the window has not made yet
    menu,     \* the frame whose words the menu shows, or None
    letGo     \* history only: a frame has let go of words after a comment. No rule reads it. Without it every state an
              \* unselect reaches is also reached by a dismissal and a collapse, so the check could not show it fires.

vars == <<selected, offered, pending, last, unsel, front, leaving, menu, letGo>>

TypeOK ==
    /\ selected \in [Frames -> BOOLEAN]
    /\ offered \in [Frames -> BOOLEAN]
    /\ pending \in [Frames -> 0..MaxQueue]
    /\ last \in [Frames -> Kinds]
    /\ unsel \in [Frames -> BOOLEAN]
    /\ front \in Frames
    /\ leaving \subseteq Frames
    /\ menu \in Frames \cup {None}
    /\ letGo \in BOOLEAN

\* words: The first frame is on screen with nothing selected, nothing said and no menu.
Init ==
    /\ selected = [f \in Frames |-> FALSE]
    /\ offered = [f \in Frames |-> FALSE]
    /\ pending = [f \in Frames |-> 0]
    /\ last = [f \in Frames |-> "withdraw"]
    /\ unsel = [f \in Frames |-> FALSE]
    /\ front = 0
    /\ leaving = {}
    /\ menu = None
    /\ letGo = FALSE

\* The runtime's withdraw: a frame that had offered words says they are gone.
Withdrawn(f) ==
    IF offered[f]
    THEN /\ offered' = [offered EXCEPT ![f] = FALSE]
         /\ pending' = [pending EXCEPT ![f] = @ + 1]
         /\ last' = [last EXCEPT ![f] = "withdraw"]
    ELSE UNCHANGED <<offered, pending, last>>

\* code: host/src/canvas-runtime/runtime.js:512
\* words: The user selects words in the frame on screen with the pointer or the keys, and its runtime offers them.
Select(f) ==
    /\ f = front
    /\ pending[f] < MaxQueue
    /\ selected' = [selected EXCEPT ![f] = TRUE]
    /\ offered' = [offered EXCEPT ![f] = TRUE]
    /\ pending' = [pending EXCEPT ![f] = @ + 1]
    /\ last' = [last EXCEPT ![f] = "offer"]
    /\ UNCHANGED <<unsel, front, leaving, menu, letGo>>

\* code: host/src/canvas-runtime/runtime.js:513
\* words: Offered words move with the frame's scroll or size, and the runtime says where they are now.
Move(f) ==
    /\ offered[f]
    /\ pending[f] < MaxQueue
    /\ pending' = [pending EXCEPT ![f] = @ + 1]
    /\ last' = [last EXCEPT ![f] = "move"]
    /\ UNCHANGED <<selected, offered, unsel, front, leaving, menu, letGo>>

\* code: host/src/canvas-runtime/runtime.js:510
\* words: Offered words scroll out of the frame's view: still selected, but no longer offered.
OutOfView(f) ==
    /\ offered[f]
    /\ pending[f] < MaxQueue
    /\ offered' = [offered EXCEPT ![f] = FALSE]
    /\ pending' = [pending EXCEPT ![f] = @ + 1]
    /\ last' = [last EXCEPT ![f] = "withdraw"]
    /\ UNCHANGED <<selected, unsel, front, leaving, menu, letGo>>

\* code: host/src/canvas-runtime/runtime.js:521
\* words: The words stop being selected: a press in the drawing, Escape, its own script or a revision. The runtime withdraws them.
Collapse(f) ==
    /\ selected[f]
    /\ pending[f] < MaxQueue
    /\ selected' = [selected EXCEPT ![f] = FALSE]
    /\ Withdrawn(f)
    /\ UNCHANGED <<unsel, front, leaving, menu, letGo>>

\* code: ui/src/features/canvas-panel/LiveDrawing.tsx:109
\* words: The window hears a frame's next message. Only the frame on screen counts: an offer takes the menu, a withdrawal ends its own words' menu, a move keeps it.
Deliver(f) ==
    /\ pending[f] > 0
    /\ \E h \in Kinds :
        /\ pending[f] = 1 => h = last[f]
        /\ pending' = [pending EXCEPT ![f] = @ - 1]
        /\ menu' = IF f # front THEN menu
                   ELSE IF h = "offer" THEN f
                   ELSE IF h = "withdraw" /\ menu = f THEN None
                   ELSE menu
    /\ UNCHANGED <<selected, offered, last, unsel, front, leaving, letGo>>

\* code: ui/src/features/selection/SelectionMenu.tsx:57
\* words: The window hides the menu by itself: a press elsewhere, the window losing focus, or Escape in the window. The frame keeps its words.
Dismiss ==
    /\ menu # None
    /\ menu' = None
    /\ UNCHANGED <<selected, offered, pending, last, unsel, front, leaving, letGo>>

\* code: ui/src/features/selection/SelectionMenu.tsx:118
\* words: Comment takes the words for the hobkin's box, hides the menu and tells their frame to let them go.
Comment ==
    /\ menu # None
    /\ unsel' = [unsel EXCEPT ![menu] = TRUE]
    /\ menu' = None
    /\ UNCHANGED <<selected, offered, pending, last, front, leaving, letGo>>

\* code: host/src/canvas-runtime/runtime.js:529
\* words: The frame hears unselect: it lets go of its words and withdraws whatever it offered since.
Unselect(f) ==
    /\ unsel[f]
    /\ pending[f] < MaxQueue
    /\ unsel' = [unsel EXCEPT ![f] = FALSE]
    /\ selected' = [selected EXCEPT ![f] = FALSE]
    /\ Withdrawn(f)
    /\ letGo' = TRUE
    /\ UNCHANGED <<front, leaving, menu>>

\* code: ui/src/features/canvas-panel/LiveDrawing.tsx:212
\* words: A fresh frame has loaded and takes the screen; the one it replaced is leaving.
Swap ==
    /\ front < MaxFrame
    /\ front' = front + 1
    /\ leaving' = leaving \cup {front}
    /\ UNCHANGED <<selected, offered, pending, last, unsel, menu, letGo>>

\* code: ui/src/features/canvas-panel/LiveDrawing.tsx:171
\* words: The window withdraws the words of a frame that left the screen.
Settle(f) ==
    /\ f \in leaving
    /\ leaving' = leaving \ {f}
    /\ menu' = IF menu = f THEN None ELSE menu
    /\ UNCHANGED <<selected, offered, pending, last, unsel, front, letGo>>

Next ==
    \/ \E f \in Frames : Select(f)
    \/ \E f \in Frames : Move(f)
    \/ \E f \in Frames : OutOfView(f)
    \/ \E f \in Frames : Collapse(f)
    \/ \E f \in Frames : Deliver(f)
    \/ Dismiss
    \/ Comment
    \/ \E f \in Frames : Unselect(f)
    \/ Swap
    \/ \E f \in Frames : Settle(f)

Spec == Init /\ [][Next]_vars

\* words: Words are offered only while they are selected.
OfferedSelected == \A f \in Frames : offered[f] => selected[f]

\* words: A frame that no longer offers words has a withdrawal as the last thing it said, if it said anything not yet heard.
WithdrawnLast == \A f \in Frames : (~offered[f] /\ pending[f] > 0) => last[f] = "withdraw"

\* words: Only frames that were on screen leave it.
LeavingOld == \A f \in leaving : f < front

\* words: The menu shows the words of the frame on screen, or of one leaving it, never of one already gone.
MenuOnScreen == menu = None \/ menu = front \/ menu \in leaving

\* words: Once the window has heard all the frame on screen said, its menu shows that frame's words only while the frame still offers them.
MenuHeard == (menu = front /\ pending[front] = 0) => offered[front]

\* words: The window has heard everything and no frame is leaving.
Quiet == leaving = {} /\ pending[front] = 0

\* words: With nothing on its way, a menu shows only over words still selected in the drawing on screen.
NoStaleMenu == Quiet => (menu # None => menu = front /\ offered[front] /\ selected[front])

Inv == TypeOK /\ OfferedSelected /\ WithdrawnLast /\ LeavingOld /\ MenuOnScreen /\ MenuHeard

\* words: The model starts in a state that satisfies the inductive invariant.
THEOREM InitInv == Init => Inv
BY NoneIsNoFrame, Bounds DEF Init, Inv, TypeOK, OfferedSelected, WithdrawnLast, LeavingOld, MenuOnScreen, MenuHeard, Frames, Kinds

\* words: Every step keeps the inductive invariant.
THEOREM StepInv == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE NoneIsNoFrame, Bounds DEF Inv, TypeOK, OfferedSelected, WithdrawnLast, LeavingOld, MenuOnScreen, MenuHeard, Frames, Kinds
<1>1. ASSUME NEW f \in Frames, Select(f) PROVE Inv'
  BY <1>1 DEF Select
<1>2. ASSUME NEW f \in Frames, Move(f) PROVE Inv'
  BY <1>2 DEF Move
<1>3. ASSUME NEW f \in Frames, OutOfView(f) PROVE Inv'
  BY <1>3 DEF OutOfView
<1>4. ASSUME NEW f \in Frames, Collapse(f) PROVE Inv'
  <2>1. CASE offered[f]
    BY <1>4, <2>1 DEF Collapse, Withdrawn
  <2>2. CASE ~offered[f]
    BY <1>4, <2>2 DEF Collapse, Withdrawn
  <2> QED BY <2>1, <2>2
<1>5. ASSUME NEW f \in Frames, Deliver(f) PROVE Inv'
  BY <1>5 DEF Deliver
<1>6. ASSUME Dismiss PROVE Inv'
  BY <1>6 DEF Dismiss
<1>7. ASSUME Comment PROVE Inv'
  BY <1>7 DEF Comment
<1>8. ASSUME NEW f \in Frames, Unselect(f) PROVE Inv'
  <2>1. CASE offered[f]
    BY <1>8, <2>1 DEF Unselect, Withdrawn
  <2>2. CASE ~offered[f]
    BY <1>8, <2>2 DEF Unselect, Withdrawn
  <2> QED BY <2>1, <2>2
<1>9. ASSUME Swap PROVE Inv'
  BY <1>9 DEF Swap
<1>10. ASSUME NEW f \in Frames, Settle(f) PROVE Inv'
  BY <1>10 DEF Settle
<1>11. CASE UNCHANGED vars
  BY <1>11 DEF vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11 DEF Next

\* words: The invariant holds in every state the model reaches.
THEOREM AlwaysInv == Spec => []Inv
BY InitInv, StepInv, PTL DEF Spec

\* words: The invariant gives the user-facing rule: no stale menu once everything said has been heard.
THEOREM QuietNoStale == Inv => NoStaleMenu
BY NoneIsNoFrame DEF Inv, TypeOK, OfferedSelected, MenuOnScreen, MenuHeard, NoStaleMenu, Quiet, Frames
====
