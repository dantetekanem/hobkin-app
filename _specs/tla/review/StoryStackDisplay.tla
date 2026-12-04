---- MODULE StoryStackDisplay ----
\* models: ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES bottom, top, solo, display
\* words: Three distinct size ranks with all higher-order ranks equal.
Ranks == 1..3
\* words: The best layer determines the stack's position; layer order determines its display.
Arrange(b, t, s) == IF b < s \/ t < s THEN <<"bottom", "top", "solo">> ELSE <<"solo", "bottom", "top">>
\* words: Start with the bottom layer having the smallest size.
Init == bottom = 1 /\ top = 2 /\ solo = 3 /\ display = Arrange(bottom, top, solo)
\* code: ui/src/features/work/review-story.ts:46
\* words: Observe any assignment of distinct size ranks to the three rows.
Observe == /\ bottom' \in Ranks /\ top' \in Ranks /\ solo' \in Ranks
           /\ bottom' # top' /\ bottom' # solo' /\ top' # solo'
           /\ display' = Arrange(bottom', top', solo')
\* words: Refresh the displayed order.
Next == Observe
\* words: The two layers are adjacent, bottom first, and the solo row leads only if smaller than both layers.
Correct == /\ bottom \in Ranks /\ top \in Ranks /\ solo \in Ranks
           /\ bottom # top /\ bottom # solo /\ top # solo
           /\ (display = <<"bottom", "top", "solo">> \/ display = <<"solo", "bottom", "top">>)
           /\ (display[1] = "solo" <=> solo < bottom /\ solo < top)
vars == <<bottom, top, solo, display>>
\* words: The projection can refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct, Arrange, Ranks
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Observe, Arrange, Ranks, vars
====
