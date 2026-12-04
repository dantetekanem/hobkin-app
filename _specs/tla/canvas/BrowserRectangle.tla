---- MODULE BrowserRectangle ----
EXTENDS Integers, TLAPS
\* models: ui/src/features/canvas-panel/browser.ts
Edges == {-10, 0, 23, 24, 50, 80}
WindowSizes == {0, 24, 50}
VARIABLES left, right, window
\* words: A rounded interval is clipped to a window axis.
Start == IF left < 0 THEN 0 ELSE left
End == IF right > window THEN window ELSE right
Length == End - Start
Visible == Length >= 24
\* words: Initially there are valid rounded edges and a nonnegative window size.
Init == /\ left \in Edges /\ right \in Edges /\ window \in WindowSizes
\* code: ui/src/features/canvas-panel/browser.ts:91
\* words: Layout may observe any rounded interval and window size.
Layout == /\ left' \in Edges /\ right' \in Edges /\ window' \in WindowSizes
Next == Layout
\* words: An interval selected for display fits inside the window and is at least 24 points long.
Safe == Visible => /\ Start >= 0 /\ End <= window /\ Length >= 24
\* words: The clipping rule holds for all initial intervals.
THEOREM InitialSafe == Init => Safe
BY SMT DEF Init, Safe, Visible, Start, End, Length, Edges, WindowSizes
\* words: The clipping rule holds after every layout observation.
THEOREM Preserved == Safe /\ Next => Safe'
BY SMT DEF Safe, Visible, Start, End, Length, Next, Layout, Edges, WindowSizes
====
