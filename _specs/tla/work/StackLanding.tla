---- MODULE StackLanding ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/stacks.mjs, packages/hobkin/src/cli/work/controls.mjs
CONSTANT N
VARIABLES landed, refused

\* words: No layer has landed or been refused yet.
Init == landed = 0 /\ refused = FALSE

\* words: Only the first remaining layer is eligible for landing.
Eligible(i) == i = landed + 1 /\ i <= N

\* code: packages/hobkin/src/cli/work/controls.mjs:537
\* words: An eligible merge advances the landed prefix by one.
Merge == /\ landed < N /\ landed' = landed + 1 /\ UNCHANGED refused

\* code: packages/hobkin/src/cli/work/controls.mjs:525
\* words: An attempt above the bottom is refused without advancing the prefix.
Refuse == /\ landed + 1 < N /\ refused' = TRUE /\ UNCHANGED landed

\* words: The only transitions are a bottom merge and an upper-layer refusal.
Next == Merge \/ Refuse

\* words: Landed layers always form a bounded prefix.
Safety == landed \in 0..N

\* words: The initial prefix is bounded for any positive stack size.
THEOREM InitialSafety == N \in Nat /\ Init => Safety
BY SMT DEF Init, Safety

\* words: Either transition preserves the bounded prefix.
THEOREM PreserveSafety == N \in Nat /\ Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Merge, Refuse

\* words: No modeled merge skips a layer and a refusal never lands one.
THEOREM NoSkip == Next => (landed' = landed \/ landed' = landed + 1)
BY SMT DEF Next, Merge, Refuse
====
