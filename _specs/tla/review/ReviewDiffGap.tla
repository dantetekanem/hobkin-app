---- MODULE ReviewDiffGap ----
\* models: ui/src/features/review/code/diff-rows.ts, ui/src/features/review/code/DiffView.tsx
EXTENDS Integers, TLC, TLAPS
VARIABLE hidden
vars == <<hidden>>
\* words: The sampled middle gap has 53 rows after the three context lines on each side.
Size == 53
\* words: A reveal takes twenty rows or all remaining rows, whichever is smaller.
Remaining(n) == IF n > 20 THEN n - 20 ELSE 0
\* words: Initially all rows of this gap are hidden.
Init == hidden = Size
\* code: ui/src/features/review/code/diff-rows.ts:180
\* words: Reveal rows from either end of a visible gap.
Expand == /\ hidden > 0 /\ hidden' = Remaining(hidden)
\* code: ui/src/features/review/code/diff-rows.ts:186
\* words: Whole file reveals the remainder.
Whole == /\ hidden > 0 /\ hidden' = 0
\* words: The viewer can reveal a gap or show the whole file.
Next == Expand \/ Whole
\* words: A gap never hides more rows than it initially contained or fewer than zero.
Bounds == hidden \in 0..Size
\* words: The viewer starts with a folded gap and can only reveal rows.
Spec == Init /\ [][Next]_vars
\* words: The initial gap is within bounds.
THEOREM InitialBounds == Init => Bounds
BY DEF Init, Bounds, Size
\* words: Revealing rows preserves bounds and cannot hide additional rows.
THEOREM RevealSafety == Bounds /\ [Next]_vars => Bounds' /\ hidden' <= hidden
BY DEF Bounds, Next, Expand, Whole, Remaining, Size, vars
====
