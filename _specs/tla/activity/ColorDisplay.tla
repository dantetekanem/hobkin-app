---- MODULE ColorDisplay ----
\* models: ui/src/features/agent-activity/colors.ts
EXTENDS TLAPS
VARIABLES present, cached, near, colored, asks
vars == <<present, cached, near, colored, asks>>
\* words: A present text with cached colors needs no new coloring request.
Colored(p,c) == p /\ c
\* words: Only visible or nearby uncached text asks for colors.
Asks(p,c,n) == p /\ ~c /\ n
\* words: An absent text has no colors and asks for none.
Init == /\ present = FALSE /\ cached = FALSE /\ near = FALSE
        /\ colored = FALSE /\ asks = FALSE
\* code: ui/src/features/agent-activity/colors.ts:125
\* words: Observe a text with its current cache availability and proximity.
Observe == /\ present' \in BOOLEAN /\ cached' \in BOOLEAN /\ near' \in BOOLEAN
           /\ colored' = Colored(present',cached') /\ asks' = Asks(present',cached',near')
\* words: A previously colored text never waits for a new request, and absent or distant text never asks.
Invariant == /\ colored = Colored(present,cached) /\ asks = Asks(present,cached,near)
             /\ ~(colored /\ asks) /\ (asks => present /\ near /\ ~cached)
\* words: The projection may be observed repeatedly.
Spec == Init /\ [][Observe]_vars
THEOREM Init => Invariant
BY DEF Init, Invariant, Colored, Asks
THEOREM Invariant /\ Observe => Invariant'
BY DEF Invariant, Observe, Colored, Asks
====
