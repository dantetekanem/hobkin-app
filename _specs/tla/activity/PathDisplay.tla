---- MODULE PathDisplay ----
\* models: ui/src/components/file-path.ts
EXTENDS Naturals, TLAPS
VARIABLES width, kept, marked
vars == <<width, kept, marked>>
\* words: The fixed path aa/bb/c.dd keeps the longest fitting folder suffix, then its name, then its name's end.
Keep(w) == IF w = 0 \/ w = 10 THEN 10 ELSE IF w >= 9 THEN 8 ELSE IF w >= 6 THEN 5 ELSE IF w >= 4 THEN 4 ELSE w-1
\* words: A mark fits alongside the retained suffix except when the whole path or bare name is shown.
Mark(w) == w # 0 /\ w # 10 /\ (w >= 6 \/ w < 4)
\* words: Before measurement the path is whole.
Init == /\ width = 0 /\ kept = 10 /\ marked = FALSE
\* code: ui/src/components/file-path.ts:22
\* words: A resize recalculates the retained suffix and mark.
Resize == \E w \in 0..10: /\ width' = w /\ kept' = Keep(w) /\ marked' = Mark(w)
\* words: The visible suffix fits a measured row, and the omitted prefix completes the path.
Invariant == /\ width \in 0..10 /\ kept = Keep(width) /\ marked = Mark(width)
             /\ kept \in 0..10 /\ (width = 0 \/ kept + (IF marked THEN 1 ELSE 0) <= width)
\* words: The row may be resized repeatedly.
Spec == Init /\ [][Resize]_vars
THEOREM Init => Invariant
BY SMT DEF Init, Invariant, Keep, Mark
THEOREM Invariant /\ Resize => Invariant'
BY SMT DEF Invariant, Resize, Keep, Mark
====
