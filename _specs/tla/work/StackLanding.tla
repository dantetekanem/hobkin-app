---- MODULE StackLanding ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/stacks.mjs, packages/hobkin/src/cli/work/controls.mjs
CONSTANT N
VARIABLES landed, refused

\* words: Exactly the unlanded layers above the bottom are blocked by ancestry.
Blocked(i) == i \in 1..N /\ i > landed + 1

\* words: No layer has landed or been refused yet.
Init == landed = 0 /\ refused = FALSE

\* words: Only the first remaining layer is eligible for landing.
Eligible(i) == i = landed + 1 /\ i <= N

\* code: packages/hobkin/src/cli/work/controls.mjs:537
\* words: An eligible merge advances the landed prefix by one.
MergeLayer(i) == /\ Eligible(i) /\ landed' = i /\ UNCHANGED refused

\* words: A merge request chooses one eligible layer.
Merge == \E i \in 1..N: MergeLayer(i)

\* code: packages/hobkin/src/cli/work/controls.mjs:538
\* words: A merge or publish request above the bottom is refused without advancing the prefix.
RefuseLayer(i) == /\ Blocked(i) /\ refused' = TRUE /\ UNCHANGED landed

\* words: An upper-layer request can be refused for any blocked layer.
Refuse == \E i \in 1..N: RefuseLayer(i)

\* words: The only transitions are a bottom merge and an upper-layer refusal.
Next == Merge \/ Refuse

\* words: Landed layers always form a bounded prefix.
Safety == landed \in 0..N

\* words: The initial prefix is bounded for any positive stack size.
THEOREM InitialSafety == N \in Nat /\ Init => Safety
BY SMT DEF Init, Safety

\* words: Either transition preserves the bounded prefix.
THEOREM PreserveSafety == N \in Nat /\ Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Merge, MergeLayer, Eligible, Refuse, RefuseLayer, Blocked

\* words: No modeled merge skips a layer and a refusal never lands one.
THEOREM NoSkip == Next => (landed' = landed \/ landed' = landed + 1)
BY SMT DEF Next, Merge, MergeLayer, Eligible, Refuse, RefuseLayer, Blocked

\* words: A blocked layer cannot be merged, and refusal leaves all landing eligibility unchanged.
THEOREM BlockedCannotMerge == \A i \in 1..N: Blocked(i) => ~MergeLayer(i)
BY SMT DEF Blocked, MergeLayer, Eligible

\* words: A refusal leaves the landed prefix, and hence the bottom, unchanged.
THEOREM RefusalPreservesBottom == Refuse => landed' = landed
BY SMT DEF Refuse, RefuseLayer
====
