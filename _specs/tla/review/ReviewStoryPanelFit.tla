---- MODULE ReviewStoryPanelFit ----
\* models: ui/src/features/review/story/camera.ts, ui/src/features/review/story/StoryLayer.tsx, ui/src/features/review/ReviewScreen.tsx
EXTENDS ReviewStory, TLAPS
VARIABLES share, saved, open, zoom
Panel == INSTANCE ReviewPanelShare
\* words: The combined state includes remembered story, persisted panel share and settled zoom.
state == <<vars, share, saved, open, zoom>>
\* words: Compact and spread square focus extents, in normalized graph units.
Extent(s, a) == IF a \/ s = 0 THEN 10 ELSE 40
\* words: The available height shrinks by the visible panel percentage.
Room(p, o) == IF o THEN 100 - p ELSE 100
\* words: Zoom in quarter units keeps the whole focus within both axes.
Fits(s, a, p, o, z) == z > 0 /\ z * Extent(s, a) <= 160 /\ z * Extent(s, a) <= 4 * Room(p, o)
\* words: Abstract a settled fitting zoom for compact or spread focus and narrow or wide room.
Frame(s, a, p, o) == IF Extent(s, a) = 40 THEN (IF Room(p, o) < 40 THEN 3 ELSE 4)
                  ELSE IF Room(p, o) < 40 THEN 12 ELSE 16
\* words: Initially the story has a closed panel with its default share.
FitInit == Init /\ Panel!Init /\ open = FALSE /\ zoom = Frame(step, away, share, open)
\* code: ui/src/features/review/story/StoryLayer.tsx:132
\* words: Story navigation recomputes framing with the same panel coverage.
Move == Next /\ UNCHANGED <<share, saved, open>> /\ zoom' = Frame(step', away', share, open)
\* code: ui/src/features/review/story/StoryLayer.tsx:112
\* words: Opening or closing the panel recomputes framing for the remembered focus.
Toggle == /\ open' = ~open /\ UNCHANGED <<vars, share, saved>> /\ zoom' = Frame(step, away, share, open')
\* code: ui/src/features/review/story/StoryLayer.tsx:112
\* words: Resizing or restoring the panel recomputes framing without changing navigation.
Cover == Panel!Next /\ UNCHANGED <<vars, open>> /\ zoom' = Frame(step, away, share', open)
\* words: The combined transitions preserve story, share and settled framing.
FitNext == Move \/ Toggle \/ Cover
\* words: Story marks, saved share and whole-focus containment hold simultaneously.
Safe == Inv /\ Panel!SafeShare /\ open \in BOOLEAN /\ Fits(step, away, share, open, zoom)
\* words: The combined system starts fresh and follows the named transitions.
FitSpec == FitInit /\ [][FitNext]_state
\* words: The selected zoom fits for every valid step and panel share.
THEOREM FrameFits == \A s \in Steps, a \in BOOLEAN, p \in 20..70, o \in BOOLEAN : Fits(s, a, p, o, Frame(s, a, p, o))
BY SMT DEF Steps, Fits, Frame, Extent, Room
\* words: The initial combined state satisfies all three invariants.
THEOREM Initial == FitInit => Safe
BY SMT DEF FitInit, Safe, Init, Inv, Steps, Panel!Init, Panel!SafeShare, Fits, Frame, Extent, Room
\* words: Each interacting transition preserves the combined invariant.
THEOREM Preserve == Safe /\ FitNext => Safe'
BY SMT DEF Safe, FitNext, Move, Toggle, Cover, Inv, Steps, Next, Visit, Detour, Return, Reopen,
   Panel!Next, Panel!Resize, Panel!Restore, Panel!Clamp, Panel!Requests, Panel!SafeShare, Fits, Frame, Extent, Room, vars
====
