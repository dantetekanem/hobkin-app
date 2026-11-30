---- MODULE StackPlaces ----
EXTENDS Naturals, FiniteSets, TLAPS
\* models: packages/hobkin/src/cli/work/stacks.mjs, host/src/review/sources.ts
VARIABLES shape, live

\* words: The bounded survey has three finished branches, either a chain or a fork.
Layers == 1..3
\* words: Each layer has one immediate parent, or zero for the root.
Parent(i) == IF i = 1 THEN 0 ELSE IF i = 3 /\ shape = "chain" THEN 2 ELSE 1
\* words: All finished branches are initially waiting, on either topology.
Init == /\ shape \in {"chain", "fork"} /\ live = Layers

\* code: packages/hobkin/src/cli/work/stacks.mjs:57
\* words: The immediate predecessor is the reported base when still waiting; zero represents the default base.
Below(i) == IF Parent(i) \in live THEN Parent(i) ELSE 0
\* code: host/src/review/sources.ts:125
\* words: Reviewing a waiting layer uses the reported predecessor, or the default branch.
ReviewBase(i) == Below(i)
\* words: Only a waiting branch with no waiting predecessor can land.
Eligible(i) == i \in live /\ Below(i) = 0
\* code: packages/hobkin/src/cli/work/stacks.mjs:35
\* words: After a bottom merge, a fresh survey removes that layer and leaves the topology intact.
Land(i) == /\ Eligible(i) /\ live' = live \ {i} /\ UNCHANGED shape
\* words: Landing chooses one eligible layer.
Next == \E i \in Layers: Land(i)
\* code: packages/hobkin/src/cli/work/stacks.mjs:37
\* words: A waiting layer reports one plus the number of its remaining ancestors, for the bounded chain or fork.
LayerNumber(i) == 1 + (IF Below(i) # 0 THEN 1 ELSE 0) + (IF i = 3 /\ shape = "chain" /\ 1 \in live THEN 1 ELSE 0)
\* code: packages/hobkin/src/cli/work/stacks.mjs:54
\* words: A branch has a stack place only while it has a waiting predecessor or child.
HasPlace(i) == i \in live /\ (Below(i) # 0 \/ \E j \in live: Below(j) = i)
\* words: Waiting branches remain among the original layers, and a waiting root of a chain cannot outlive a landed intermediate layer.
Safety == /\ live \subseteq Layers /\ shape \in {"chain", "fork"}
          /\ (shape = "chain" /\ 1 \in live /\ 3 \in live => 2 \in live)
\* words: The initial waiting set is valid.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Layers
\* words: Removing a layer cannot introduce another branch.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Land, Eligible, Below, Parent
\* words: A nondefault review base is a waiting predecessor, and that layer cannot land yet.
THEOREM ReviewGate == \A i \in Layers: ReviewBase(i) # 0 => (ReviewBase(i) \in live /\ ~Eligible(i))
BY SMT DEF ReviewBase, Below, Eligible
\* words: After its predecessor lands, a surviving child uses the default base and becomes eligible.
THEOREM AdvanceBase == \A i,j \in Layers: (i # j /\ j \in live /\ Parent(j) = i /\ Land(i)) => (ReviewBase(j)' = 0 /\ Eligible(j)')
BY SMT DEF Land, Eligible, ReviewBase, Below, Parent

\* words: A waiting layer has an upper-layer number exactly when its predecessor is still waiting.
THEOREM NumberGate == Safety => \A i \in live: (LayerNumber(i) = 1) <=> Eligible(i)
BY SMT DEF Safety, Layers, LayerNumber, Eligible, Below, Parent

\* words: Once a fork's root lands, both remaining children have no stack place.
THEOREM ForkSeparates == Safety /\ shape = "fork" /\ Land(1) => \A i \in live': ~HasPlace(i)'
BY SMT DEF Safety, Layers, Land, Eligible, HasPlace, Below, Parent
====
