---- MODULE ReviewStoryPanelFit ----
\* models: ui/src/features/review/story/camera.ts, ui/src/features/review/story/StoryLayer.tsx, ui/src/features/review/ReviewScreen.tsx
EXTENDS Naturals, TLAPS
VARIABLES focus, panel, zoom
vars == <<focus, panel, zoom>>
\* words: Two representative focus extents in normalized graph units.
Focus == {1, 4}
\* words: Closed, default and maximum panel coverage in normalized units.
Panels == {0, 3, 7}
\* words: The available height shrinks as the panel opens; the width is fixed at four units.
Room(p) == 10 - p
\* words: A framing choice may reduce zoom to fit both axes without discarding nodes.
Fits(f, p, z) == z > 0 /\ z * f <= 16 /\ z * f <= 4 * Room(p)
\* words: Choose a positive bounded zoom compatible with the whole focus.
Frame(f, p) == IF f = 4 THEN (IF p = 7 THEN 3 ELSE 4) ELSE IF p = 7 THEN 12 ELSE 16
\* words: Initially the compact focus is framed with the code closed.
Init == focus = 1 /\ panel = 0 /\ zoom = Frame(focus, panel)
\* code: ui/src/features/review/story/StoryLayer.tsx:132
\* words: Moving to another step recomputes framing for the existing panel.
Move == \E f \in Focus: /\ focus' = f /\ UNCHANGED panel /\ zoom' = Frame(f, panel)
\* code: ui/src/features/review/story/StoryLayer.tsx:112
\* words: Opening, resizing or closing the panel recomputes framing for the existing focus.
Cover == \E p \in Panels: /\ panel' = p /\ UNCHANGED focus /\ zoom' = Frame(focus, p)
\* words: The settled camera may change on story movement or panel coverage.
Next == Move \/ Cover
\* words: Both story and panel domains are valid and the whole focus fits the remaining room.
Safe == focus \in Focus /\ panel \in Panels /\ Fits(focus, panel, zoom)
\* words: The bounded model allows settled updates and stuttering.
Spec == Init /\ [][Next]_vars
\* words: The initial framing fits.
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, Focus, Panels, Fits, Frame, Room
\* words: Both interactions preserve the whole-focus containment bound.
THEOREM Preserve == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Move, Cover, Focus, Panels, Fits, Frame, Room
====
