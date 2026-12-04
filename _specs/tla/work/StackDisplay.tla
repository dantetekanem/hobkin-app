---- MODULE StackDisplay ----
EXTENDS Naturals, FiniteSets, TLAPS
\* models: ui/src/features/work/stacks.ts, host/src/work.ts
CONSTANT N
VARIABLES landed, shown, opened

\* words: Remaining layers form a suffix of a fixed linear stack.
Remaining == (landed + 1)..N
\* words: The lowest displayed layer is the whole card even when earlier layers are missing.
Lowest == IF shown = {} THEN 0 ELSE CHOOSE i \in shown: \A j \in shown: i <= j
\* code: host/src/work.ts:526
\* words: The ancestry gate permits a merge choice only for the actual bottom, regardless of expansion.
MergeChoice(i) == i \in shown /\ i = landed + 1
\* words: Initially the whole stack is shown and no upper card is open.
Init == /\ landed = 0 /\ shown = 1..N /\ opened = {}
\* code: ui/src/features/work/stacks.ts:26
\* words: A snapshot may show any subset of remaining layers, without changing the landed prefix.
Snapshot == /\ shown' \in SUBSET Remaining /\ opened' = {} /\ UNCHANGED landed
\* code: ui/src/features/work/StackGroup.tsx:67
\* words: Opening a displayed upper layer changes its presentation only.
Open(i) == /\ i \in shown /\ i # Lowest /\ opened' = opened \cup {i} /\ UNCHANGED <<landed, shown>>
\* words: An upper card can be opened.
Expand == \E i \in shown: Open(i)
\* code: packages/hobkin/src/cli/work/controls.mjs:538
\* words: After an eligible merge, the next snapshot removes the landed layer and resets expansion.
Land == /\ MergeChoice(landed + 1) /\ landed' = landed + 1 /\ shown' = shown \ {landed + 1} /\ opened' = {}
\* words: Snapshots, expansion and bottom landing are the modeled changes.
Next == Snapshot \/ Expand \/ Land
\* words: All displayed layers remain unlanded, and open cards belong to the display.
Safety == /\ landed \in 0..N /\ shown \subseteq Remaining /\ opened \subseteq shown
\* words: The initial display contains only unlanded layers.
THEOREM InitialSafety == N \in Nat /\ Init => Safety
BY SMT DEF Init, Safety, Remaining
\* words: Each display transition preserves the relationship between shown and remaining layers.
THEOREM PreserveSafety == N \in Nat /\ Safety /\ Next => Safety'
BY SMT DEF Safety, Remaining, Next, Snapshot, Expand, Open, Land, MergeChoice
\* words: An upper layer never receives a merge choice just because it is drawn as a whole card.
THEOREM NoUpperChoice == \A i \in 1..N: i > landed + 1 => ~MergeChoice(i)
BY SMT DEF MergeChoice
\* words: Expansion cannot change any merge choice.
THEOREM ExpansionSafe == Expand => \A i \in 1..N: MergeChoice(i)' = MergeChoice(i)
BY SMT DEF Expand, Open, MergeChoice
====
