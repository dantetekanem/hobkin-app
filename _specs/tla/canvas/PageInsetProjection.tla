---- MODULE PageInsetProjection ----
EXTENDS TLAPS
\* models: ui/src/app/view-store.ts, ui/src/app/Canvas.tsx
VARIABLE frame
\* words: A draw is classified by its page, split, current inset and motion preference.
Frames == [onPage: BOOLEAN, wasOnPage: BOOLEAN, split: BOOLEAN, wasSplit: BOOLEAN, matches: BOOLEAN, still: BOOLEAN]
Init == frame = [onPage |-> FALSE, wasOnPage |-> FALSE, split |-> FALSE, wasSplit |-> FALSE, matches |-> TRUE, still |-> FALSE]
\* words: The next draw observes a possibly different frame.
\* code: ui/src/app/view-store.ts:74
Observe == frame' \in Frames
Spec == Init /\ [][Observe]_frame
\* words: A leaving or already-correct page stays; only an actual split transition animates.
Move == IF ~frame.onPage \/ frame.matches THEN "leave"
        ELSE IF frame.wasOnPage /\ frame.split # frame.wasSplit /\ ~frame.still THEN "travel" ELSE "jump"
\* words: The selected movement respects page visibility, correct width and Still.
Safe == /\ frame \in Frames
        /\ ((~frame.onPage \/ frame.matches) => Move = "leave")
        /\ (Move = "travel" => frame.onPage /\ ~frame.matches /\ frame.wasOnPage /\ frame.split # frame.wasSplit /\ ~frame.still)
        /\ (frame.onPage /\ ~frame.matches => Move \in {"travel", "jump"})
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Move, Frames
THEOREM StepSafety == Safe /\ Observe => Safe'
BY DEF Safe, Observe, Move, Frames
====
