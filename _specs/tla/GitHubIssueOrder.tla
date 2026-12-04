---- MODULE GitHubIssueOrder ----
EXTENDS TLAPS
\* models: integrations/github/window/page-order.ts
VARIABLES order, shown

\* words: Three distinct timestamps are represented by their chronological ranks.
Projection(choice) == IF choice = "newest" THEN <<3, 2, 1>> ELSE <<1, 2, 3>>

\* words: The initial order is newest first.
Init == /\ order = "newest" /\ shown = Projection(order)

\* code: integrations/github/window/page-order.ts:119
\* words: A change of order recomputes the displayed sequence.
Choose == /\ order' \in {"newest", "oldest"}
          /\ shown' = Projection(order')

\* words: Every observation contains all three issues in the selected chronological order.
Inv == /\ order \in {"newest", "oldest"}
       /\ shown = Projection(order)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Projection

THEOREM Preservation == Inv /\ Choose => Inv'
BY SMT DEF Inv, Choose, Projection
====
