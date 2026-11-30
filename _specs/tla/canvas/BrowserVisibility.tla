---- MODULE BrowserVisibility ----
EXTENDS TLAPS
\* models: ui/src/features/canvas-panel/browser.ts, ui/src/features/canvas-panel/BrowserPane.tsx
VARIABLES opened, covered, area, closed
\* words: Initially the panel has no visible area and no native view.
Init == /\ opened = FALSE /\ covered = FALSE /\ area = FALSE /\ closed = FALSE
\* words: The view is requested only over a visible uncovered area.
Shown == opened /\ ~covered /\ area /\ ~closed
\* code: ui/src/features/canvas-panel/BrowserPane.tsx:85
\* words: Sampled layout changes may open the panel and change coverage or available area.
Layout == /\ ~closed
          /\ opened' = TRUE
          /\ covered' \in BOOLEAN
          /\ area' \in BOOLEAN
          /\ UNCHANGED closed
\* code: ui/src/features/canvas-panel/browser.ts:181
\* words: Closing prevents further layout updates for this instance.
Close == /\ ~closed /\ closed' = TRUE /\ UNCHANGED <<opened, covered, area>>
\* words: Either layout changes or the instance closes.
Next == Layout \/ Close
\* words: A covered or closed panel never requests a visible native view.
Safe == (covered \/ closed \/ ~area) => ~Shown
\* words: Every transition preserves the visibility guard.
THEOREM VisibilitySafety == Init => Safe
BY DEF Init, Safe, Shown
THEOREM VisibilityPreserved == Safe /\ Next => Safe'
BY DEF Safe, Next, Layout, Close, Shown
====
