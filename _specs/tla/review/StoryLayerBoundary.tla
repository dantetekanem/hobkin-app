---- MODULE StoryLayerBoundary ----
\* models: ui/src/features/work/review-stacks.ts, ui/src/features/work/review-story.ts
EXTENDS Naturals, Sequences
VARIABLES rows, layers, story
\* words: Each of two layers may have a change row and a pull row.
Rows == {"bottomChange", "bottomPull", "topChange", "topPull"}
\* words: A layer is present when either of its display rows is present.
BottomPresent(r) == "bottomChange" \in r \/ "bottomPull" \in r
TopPresent(r) == "topChange" \in r \/ "topPull" \in r
\* words: Deduplicate the displayed layer identities.
Unique(r) == {i \in 1..2: IF i = 1 THEN BottomPresent(r) ELSE TopPresent(r)}
\* words: Sort the remaining stack layers bottom first.
Arrange(l) == IF 1 \in l THEN (IF 2 \in l THEN <<1,2>> ELSE <<1>>) ELSE (IF 2 \in l THEN <<2>> ELSE <<>>)
\* words: The empty input has no visible layers.
Init == rows = {} /\ layers = {} /\ story = <<>>
\* code: ui/src/features/work/review-stacks.ts:40
\* words: Refresh the unique layer set and its story order from the same input list.
Observe == rows' \in SUBSET Rows /\ layers' = Unique(rows') /\ story' = Arrange(layers')
\* words: A passive display refresh changes both projections.
Next == Observe
\* words: Story order contains exactly the visible layer identities once, bottom first.
Joint == /\ rows \subseteq Rows /\ layers = Unique(rows)
         /\ (IF BottomPresent(rows) THEN (IF TopPresent(rows) THEN story = <<1,2>> ELSE story = <<1>>)
             ELSE (IF TopPresent(rows) THEN story = <<2>> ELSE story = <<>>))
vars == <<rows,layers,story>>
\* words: The projection can refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Joint
BY DEF Init, Joint, Unique, BottomPresent, TopPresent, Rows
THEOREM Preservation == Joint /\ [Next]_vars => Joint'
BY DEF Joint, Next, Observe, Unique, Arrange, BottomPresent, TopPresent, Rows, vars
====
