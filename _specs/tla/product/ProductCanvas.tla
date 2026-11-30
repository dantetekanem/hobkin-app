---- MODULE ProductCanvas ----
\* models: ui/src/app/view-store.ts
EXTENDS Integers, TLAPS
VARIABLE screen
\* words: Ordinary canvas, engaged review and proof opened from review are the bounded modes.
Modes == {"ordinary", "review", "proof"}
\* words: At a 1440 pixel window and 460 pixel chat, the review leaves 29 pixels including the divider allowance.
Growth(s) == IF s = "ordinary" THEN 0 ELSE 441
\* words: Start with the ordinary canvas.
Init == screen = "ordinary"
\* code: ui/src/app/view-store.ts:27
\* words: Enter a review, its proof, or return to an ordinary screen.
Next == \/ screen = "ordinary" /\ screen' = "review"
        \/ screen = "review" /\ screen' = "proof"
        \/ screen = "proof" /\ screen' = "review"
        \/ screen # "ordinary" /\ screen' = "ordinary"
\* words: The bounded mode leaves at least one pixel of chat uncovered.
Safe == screen \in Modes /\ Growth(screen) < 460
\* words: Follow the allowed canvas transitions.
Spec == Init /\ [][Next]_screen
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe, Modes, Growth
THEOREM StepSafe == Safe /\ [Next]_screen => Safe'
BY DEF Safe, Next, Modes, Growth
====
