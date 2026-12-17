---- MODULE GridCanvasSplit ----
\* models: ui/src/features/canvas-panel/rules.ts, ui/src/features/canvas-panel/store.ts, ui/src/features/canvas-panel/use-board.ts
\* words: Agents combined in a grid keep an open canvas split visible, note which agent owns it, follow focused canvas owners, and survive focus changes and combines without vanishing.
EXTENDS TLAPS

CONSTANTS Agents, None
ASSUME Distinct == None \notin Agents /\ Agents # {}

\* History flags witness reversible actions (Separate, FocusAgent, CloseCanvas) for TLC coverage; no rule reads them.
VARIABLES screen, grid, openAgent, openCanvas, preferred, separated, focused, closed
vars == <<screen, grid, openAgent, openCanvas, preferred, separated, focused, closed>>
history == <<separated, focused, closed>>

\* words: The active canvas owner shown beside the agent screen, or None when no on-screen agent has an open canvas.
ShownOf(sc, g, oa, oc, pref) ==
  IF sc # "agent" THEN None
  ELSE IF pref \in g /\ oc[pref] THEN pref
  ELSE IF oa \in g /\ oc[oa] THEN oa
  ELSE IF \E x \in g : oc[x] THEN CHOOSE x \in g : oc[x]
  ELSE None

Shown == ShownOf(screen, grid, openAgent, openCanvas, preferred)

StateOK(sc, g, oa, oc, pref) ==
  /\ sc \in {"agent", "other"}
  /\ g \subseteq Agents
  /\ oa \in g
  /\ oc \in [Agents -> BOOLEAN]
  /\ pref \in Agents \cup {None}

TypeOK ==
  /\ StateOK(screen, grid, openAgent, openCanvas, preferred)
  /\ separated \in BOOLEAN
  /\ focused \in BOOLEAN
  /\ closed \in BOOLEAN

\* words: Any shown canvas belongs to an agent currently on screen whose canvas is open.
ShownIsOnScreenAndOpenOf(sc, g, oa, oc, pref) ==
  ShownOf(sc, g, oa, oc, pref) # None => (sc = "agent" /\ ShownOf(sc, g, oa, oc, pref) \in g /\ oc[ShownOf(sc, g, oa, oc, pref)])

ShownIsOnScreenAndOpen ==
  ShownIsOnScreenAndOpenOf(screen, grid, openAgent, openCanvas, preferred)

\* words: Whenever any agent currently on screen has an open canvas, a split canvas is shown.
NeverVanishesWhileOpenOf(sc, g, oa, oc, pref) ==
  (sc = "agent" /\ \E a \in g : oc[a]) => ShownOf(sc, g, oa, oc, pref) # None

NeverVanishesWhileOpen ==
  NeverVanishesWhileOpenOf(screen, grid, openAgent, openCanvas, preferred)

Inv == TypeOK /\ ShownIsOnScreenAndOpen /\ NeverVanishesWhileOpen

Init ==
  /\ screen = "agent"
  /\ openAgent \in Agents
  /\ grid = {openAgent}
  /\ openCanvas = [a \in Agents |-> FALSE]
  /\ preferred = None
  /\ separated = FALSE
  /\ focused = FALSE
  /\ closed = FALSE

\* code: ui/src/features/canvas-panel/rules.ts:156
\* words: Dragging another agent onto the screen combines it into the grid, focusing it while preserving an existing open canvas when the new agent has none.
Combine(a) ==
  /\ screen = "agent"
  /\ a \in Agents
  /\ a \notin grid
  /\ grid' = grid \cup {a}
  /\ openAgent' = a
  /\ preferred' = IF openCanvas[a] THEN a ELSE IF Shown # None THEN Shown ELSE None
  /\ UNCHANGED <<screen, openCanvas, history>>

\* code: ui/src/features/canvas-panel/rules.ts:156
\* words: Separating an agent removes it from a multi-agent grid and hands focus to a remaining agent while preserving any still-open canvas.
Separate(a, nextOpen) ==
  /\ screen = "agent"
  /\ a \in grid
  /\ nextOpen \in grid \ {a}
  /\ grid' = grid \ {a}
  /\ openAgent' = IF openAgent = a THEN nextOpen ELSE openAgent
  /\ preferred' =
       IF openAgent = a /\ openCanvas[nextOpen] THEN nextOpen
       ELSE IF Shown \in (grid \ {a}) /\ openCanvas[Shown] THEN Shown
       ELSE None
  /\ separated' = TRUE
  /\ UNCHANGED <<screen, openCanvas, focused, closed>>

\* code: ui/src/features/canvas-panel/rules.ts:156
\* words: Clicking another agent in the grid focuses it, switching to its canvas if open or keeping the current canvas visible otherwise.
FocusAgent(a) ==
  /\ screen = "agent"
  /\ a \in grid
  /\ a # openAgent
  /\ openAgent' = a
  /\ preferred' = IF openCanvas[a] THEN a ELSE IF Shown # None THEN Shown ELSE None
  /\ focused' = TRUE
  /\ UNCHANGED <<screen, grid, openCanvas, separated, closed>>

\* code: ui/src/features/canvas-panel/store.ts:53
\* words: Explicitly choosing another grid agent's open canvas switches the split to that owner without moving keyboard focus.
SelectOwner(a) ==
  /\ screen = "agent"
  /\ a \in grid
  /\ openCanvas[a]
  /\ a # Shown
  /\ preferred' = a
  /\ UNCHANGED <<screen, grid, openAgent, openCanvas, history>>

\* code: ui/src/features/canvas-panel/rules.ts:156
\* words: An agent opens its canvas; the focused agent takes the split, while another grid agent does not yank an already-visible canvas.
OpenCanvas(a) ==
  /\ a \in Agents
  /\ ~openCanvas[a]
  /\ openCanvas' = [openCanvas EXCEPT ![a] = TRUE]
  /\ preferred' =
       IF screen = "agent" /\ a = openAgent THEN a
       ELSE IF screen = "agent" /\ Shown # None THEN Shown
       ELSE preferred
  /\ UNCHANGED <<screen, grid, openAgent, history>>

\* code: ui/src/features/canvas-panel/rules.ts:156
\* words: Closing an agent's canvas clears its preference so another open grid canvas or no split takes over.
CloseCanvas(a) ==
  /\ a \in Agents
  /\ openCanvas[a]
  /\ openCanvas' = [openCanvas EXCEPT ![a] = FALSE]
  /\ preferred' = IF preferred = a THEN None ELSE preferred
  /\ closed' = TRUE
  /\ UNCHANGED <<screen, grid, openAgent, separated, focused>>

\* code: ui/src/features/canvas-panel/rules.ts:140
\* words: Leaving or returning to the agent screen hides or restores the split.
SwitchScreen ==
  /\ screen' = IF screen = "agent" THEN "other" ELSE "agent"
  /\ UNCHANGED <<grid, openAgent, openCanvas, preferred, history>>

Next ==
  \/ \E a \in Agents : Combine(a)
  \/ \E a \in Agents : \E b \in Agents : Separate(a, b)
  \/ \E a \in Agents : FocusAgent(a)
  \/ \E a \in Agents : SelectOwner(a)
  \/ \E a \in Agents : OpenCanvas(a)
  \/ \E a \in Agents : CloseCanvas(a)
  \/ SwitchScreen

Spec == Init /\ [][Next]_vars

\* words: Combining an agent without an open canvas never drops or swaps the currently shown canvas.
CombineKeepsCanvas ==
  [][\A a \in Agents : (Combine(a) /\ ~openCanvas[a] /\ Shown # None) => Shown' = Shown]_vars

\* words: Focusing an agent in the grid that has no open canvas keeps the currently shown canvas visible.
FocusWithoutCanvasKeepsShown ==
  [][\A a \in Agents : (FocusAgent(a) /\ ~openCanvas[a] /\ Shown # None) => Shown' = Shown]_vars

\* words: Focusing an agent in the grid that has an open canvas switches the split to that agent.
FocusWithCanvasSwitches ==
  [][\A a \in Agents : (FocusAgent(a) /\ openCanvas[a]) => Shown' = a]_vars

THEOREM ShownProps ==
  \A sc, g, oa, oc, pref :
    StateOK(sc, g, oa, oc, pref) =>
      ShownIsOnScreenAndOpenOf(sc, g, oa, oc, pref) /\ NeverVanishesWhileOpenOf(sc, g, oa, oc, pref)
<1> SUFFICES ASSUME NEW sc, NEW g, NEW oa, NEW oc, NEW pref, StateOK(sc, g, oa, oc, pref)
             PROVE  ShownIsOnScreenAndOpenOf(sc, g, oa, oc, pref) /\ NeverVanishesWhileOpenOf(sc, g, oa, oc, pref)
  OBVIOUS
<1>1. ShownIsOnScreenAndOpenOf(sc, g, oa, oc, pref)
  <2>1. CASE sc # "agent"
    BY <2>1, Distinct DEF ShownIsOnScreenAndOpenOf, ShownOf
  <2>2. CASE sc = "agent" /\ pref \in g /\ oc[pref]
    BY <2>2, Distinct DEF StateOK, ShownIsOnScreenAndOpenOf, ShownOf
  <2>3. CASE sc = "agent" /\ ~(pref \in g /\ oc[pref]) /\ oa \in g /\ oc[oa]
    BY <2>3, Distinct DEF StateOK, ShownIsOnScreenAndOpenOf, ShownOf
  <2>4. CASE sc = "agent" /\ ~(pref \in g /\ oc[pref]) /\ ~(oa \in g /\ oc[oa]) /\ \E x \in g : oc[x]
    <3>1. PICK w \in g : oc[w] BY <2>4
    <3>2. (CHOOSE x \in g : oc[x]) \in g /\ oc[CHOOSE x \in g : oc[x]]
      BY <3>1
    <3>3. ShownOf(sc, g, oa, oc, pref) = (CHOOSE x \in g : oc[x])
      BY <2>4 DEF ShownOf
    <3> QED BY <2>4, <3>2, <3>3 DEF ShownIsOnScreenAndOpenOf
  <2>5. CASE sc = "agent" /\ ~(pref \in g /\ oc[pref]) /\ ~(oa \in g /\ oc[oa]) /\ ~(\E x \in g : oc[x])
    BY <2>5 DEF ShownIsOnScreenAndOpenOf, ShownOf
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5 DEF StateOK
<1>2. NeverVanishesWhileOpenOf(sc, g, oa, oc, pref)
  <2> SUFFICES ASSUME NEW a \in g, sc = "agent", oc[a] PROVE ShownOf(sc, g, oa, oc, pref) # None
    BY DEF NeverVanishesWhileOpenOf
  <2>1. CASE pref \in g /\ oc[pref]
    BY <2>1, Distinct DEF StateOK, ShownOf
  <2>2. CASE ~(pref \in g /\ oc[pref]) /\ oa \in g /\ oc[oa]
    BY <2>2, Distinct DEF StateOK, ShownOf
  <2>3. CASE ~(pref \in g /\ oc[pref]) /\ ~(oa \in g /\ oc[oa])
    <3>1. \E x \in g : oc[x] OBVIOUS
    <3>2. (CHOOSE x \in g : oc[x]) \in g BY <3>1
    <3>3. (CHOOSE x \in g : oc[x]) # None BY <3>2, Distinct DEF StateOK
    <3> QED BY <2>3, <3>1, <3>3 DEF ShownOf
  <2> QED BY <2>1, <2>2, <2>3
<1> QED BY <1>1, <1>2

THEOREM Initial == Init => Inv
<1>1. Init => TypeOK
  BY Distinct DEF Init, TypeOK, StateOK
<1> QED BY <1>1, ShownProps DEF Inv, TypeOK, ShownIsOnScreenAndOpen, NeverVanishesWhileOpen

THEOREM Step == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. TypeOK'
  <2>1. \A a \in Agents : Combine(a) => TypeOK'
    BY Distinct DEF Inv, TypeOK, StateOK, ShownIsOnScreenAndOpen, ShownIsOnScreenAndOpenOf, Shown, Combine, history
  <2>2. \A a \in Agents : \A b \in Agents : Separate(a, b) => TypeOK'
    BY Distinct DEF Inv, TypeOK, StateOK, ShownIsOnScreenAndOpen, ShownIsOnScreenAndOpenOf, Shown, Separate
  <2>3. \A a \in Agents : FocusAgent(a) => TypeOK'
    BY Distinct DEF Inv, TypeOK, StateOK, ShownIsOnScreenAndOpen, ShownIsOnScreenAndOpenOf, Shown, FocusAgent
  <2>4. \A a \in Agents : SelectOwner(a) => TypeOK'
    BY Distinct DEF Inv, TypeOK, StateOK, SelectOwner, history
  <2>5. \A a \in Agents : OpenCanvas(a) => TypeOK'
    BY Distinct DEF Inv, TypeOK, StateOK, ShownIsOnScreenAndOpen, ShownIsOnScreenAndOpenOf, Shown, OpenCanvas, history
  <2>6. \A a \in Agents : CloseCanvas(a) => TypeOK'
    BY Distinct DEF Inv, TypeOK, StateOK, CloseCanvas
  <2>7. SwitchScreen => TypeOK'
    BY DEF Inv, TypeOK, StateOK, SwitchScreen, history
  <2>8. UNCHANGED vars => TypeOK'
    BY DEF Inv, TypeOK, StateOK, vars
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8 DEF Next
<1>2. ShownIsOnScreenAndOpen' /\ NeverVanishesWhileOpen'
  BY <1>1, ShownProps DEF TypeOK, ShownIsOnScreenAndOpen, NeverVanishesWhileOpen
<1> QED BY <1>1, <1>2 DEF Inv

THEOREM Safety == Spec => []Inv
BY Initial, Step, PTL DEF Spec

THEOREM CombinePreserves == Inv /\ (\E a \in Agents : Combine(a) /\ ~openCanvas[a] /\ Shown # None) => Shown' = Shown
<1> SUFFICES ASSUME Inv, NEW a \in Agents, Combine(a), ~openCanvas[a], Shown # None PROVE Shown' = Shown
  OBVIOUS
<1>1. Shown \in grid /\ openCanvas[Shown]
  BY DEF Inv, ShownIsOnScreenAndOpen, ShownIsOnScreenAndOpenOf, Shown
<1>2. preferred' = Shown /\ screen' = "agent" /\ grid' = grid \cup {a} /\ openCanvas' = openCanvas
  BY DEF Combine
<1>3. preferred' \in grid' /\ openCanvas'[preferred']
  BY <1>1, <1>2
<1> QED BY <1>2, <1>3 DEF Shown, ShownOf

THEOREM FocusPreserves == Inv /\ (\E a \in Agents : FocusAgent(a) /\ ~openCanvas[a] /\ Shown # None) => Shown' = Shown
<1> SUFFICES ASSUME Inv, NEW a \in Agents, FocusAgent(a), ~openCanvas[a], Shown # None PROVE Shown' = Shown
  OBVIOUS
<1>1. Shown \in grid /\ openCanvas[Shown]
  BY DEF Inv, ShownIsOnScreenAndOpen, ShownIsOnScreenAndOpenOf, Shown
<1>2. preferred' = Shown /\ screen' = "agent" /\ grid' = grid /\ openCanvas' = openCanvas
  BY DEF FocusAgent
<1>3. preferred' \in grid' /\ openCanvas'[preferred']
  BY <1>1, <1>2
<1> QED BY <1>2, <1>3 DEF Shown, ShownOf

THEOREM FocusSwitches == Inv /\ (\E a \in Agents : FocusAgent(a) /\ openCanvas[a]) => Shown' = openAgent'
<1> SUFFICES ASSUME Inv, NEW a \in Agents, FocusAgent(a), openCanvas[a] PROVE Shown' = openAgent'
  OBVIOUS
<1>1. screen' = "agent" /\ grid' = grid /\ openAgent' = a /\ openCanvas' = openCanvas /\ preferred' = a /\ a \in grid
  BY DEF FocusAgent
<1> QED BY <1>1 DEF Shown, ShownOf
====
