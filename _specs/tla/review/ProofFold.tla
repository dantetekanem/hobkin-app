---------------- MODULE ProofFold ----------------
EXTENDS Naturals, FiniteSets
\* models: ui/src/features/proofs/math/proof-tree.ts
VARIABLES unfinished, visible

\* words: Two shallow branches each have one deep child, numbered two and four.
vars == <<unfinished, visible>>
Children == {2, 4}
Shallow == {0, 1, 3}

\* words: Initially both children are proved and the folded view hides them.
Init == unfinished = {} /\ visible = Shallow

\* words: Folding refreshed rows exposes children of unfinished branches.
\* code: ui/src/features/proofs/math/proof-tree.ts:75
Fold == /\ unfinished' \in SUBSET Children
        /\ visible' = Shallow \cup unfinished'

\* words: Shallow rows are always visible, and each unfinished child is visible.
Safety == /\ unfinished \subseteq Children
          /\ visible = Shallow \cup unfinished

\* words: A refreshed projection or unchanged view preserves the display rule.
Spec == Init /\ [][Fold]_vars

THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, Children, Shallow

THEOREM FoldSafety == Safety /\ Fold => Safety'
BY DEF Safety, Fold, Children, Shallow

THEOREM StutterSafety == Safety /\ UNCHANGED vars => Safety'
BY DEF Safety, vars
==================================================
