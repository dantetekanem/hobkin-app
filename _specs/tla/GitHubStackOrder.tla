---- MODULE GitHubStackOrder ----
EXTENDS Naturals, TLAPS
\* models: integrations/github/window/page-order.ts, shared/review/pull-stacks.ts
VARIABLES ranks, order, shown

\* words: Three distinct timestamp ranks for the bottom, top, and independent pull.
Rankings == {<<1,2,3>>, <<1,3,2>>, <<2,1,3>>, <<2,3,1>>, <<3,1,2>>, <<3,2,1>>}

\* words: The independent pull comes first only if it outranks both layers in the chosen direction.
SingleFirst(r, choice) == IF choice = "newest" THEN r[3] = 3 ELSE r[3] = 1

\* words: Keep the stack contiguous and bottom first in either order.
Projection(r, choice) == IF SingleFirst(r, choice) THEN <<3,1,2>> ELSE <<1,2,3>>

\* words: Start with any distinct timestamp ranking and newest order.
Init == /\ ranks \in Rankings /\ order = "newest" /\ shown = Projection(ranks, order)

\* code: integrations/github/window/page-order.ts:69
\* words: An order change rearranges the units without modifying the timestamps.
Choose == /\ UNCHANGED ranks /\ order' \in {"newest", "oldest"}
          /\ shown' = Projection(ranks, order')

\* words: The stack stays together and sorts as one unit by the selected extreme timestamp.
Inv == /\ ranks \in Rankings /\ order \in {"newest", "oldest"}
       /\ shown = Projection(ranks, order)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv

THEOREM Preservation == Inv /\ Choose => Inv'
BY SMT DEF Inv, Choose
====
