---- MODULE StackVisibility ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/review/stack-start.ts
VARIABLES lines, merged

\* words: Representative sizes cover below, at and above the display threshold, with zero for unknown row size.
Sizes == {0, 299, 300, 301}
\* words: Initially an unmerged change has unknown size.
Init == /\ lines = 0 /\ merged = FALSE
\* code: ui/src/features/review/stack-start.ts:34
\* words: The panel offers the button only for a known large unmerged change.
PanelOffers == ~merged /\ lines > 300
\* code: ui/src/features/review/stack-start.ts:41
\* words: The list does not know merged status and offers the menu action at every size.
RowOffers == TRUE
\* words: A change can be seen with any representative size or merged status.
Refresh == /\ lines' \in Sizes /\ merged' \in BOOLEAN
\* words: A refresh replaces the displayed facts.
Next == Refresh
\* words: Each snapshot uses one of the bounded sizes and a boolean merged status.
Safety == /\ lines \in Sizes /\ merged \in BOOLEAN
\* words: The initial facts have valid types.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Sizes
\* words: Refresh never introduces a fact outside the bounded types.
THEOREM PreserveSafety == Next => Safety'
BY SMT DEF Next, Refresh, Safety
\* words: A visible panel button implies a visible row button and an unmerged change.
THEOREM PanelImpliesRow == PanelOffers => RowOffers /\ ~merged
BY SMT DEF PanelOffers, RowOffers
\* words: Small changes retain the menu action without the prominent panel button.
THEOREM SmallMenuOnly == Safety /\ lines <= 300 => ~PanelOffers /\ RowOffers
BY SMT DEF Safety, Sizes, PanelOffers, RowOffers
====
