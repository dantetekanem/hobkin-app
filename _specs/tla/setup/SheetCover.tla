---- MODULE SheetCover ----
EXTENDS TLAPS
\* models: ui/src/features/questions/QuestionSheet.tsx, ui/src/features/questions/queue.ts
VARIABLES setup, tour, pending, visible
vars == <<setup, tour, pending, visible>>
\* words: No waiting sheet is visible at startup.
Init == /\ setup = TRUE /\ tour = FALSE /\ pending = FALSE /\ visible = FALSE
\* words: The setup and tour share one cover flag with the question sheet's visibility projection.
\* code: ui/src/features/questions/QuestionSheet.tsx:33
Observe == /\ setup' \in BOOLEAN /\ tour' \in BOOLEAN /\ pending' \in BOOLEAN
           /\ visible' = (pending' /\ ~setup' /\ ~tour')
\* words: Only passive observations of the cover and sheet projection are modeled.
Next == Observe
Spec == Init /\ [][Next]_vars
\* words: Either overlay conceals the sheet even when a question is pending.
Safe == /\ setup \in BOOLEAN /\ tour \in BOOLEAN /\ pending \in BOOLEAN
        /\ visible = (pending /\ ~setup /\ ~tour)
THEOREM Init => Safe
BY DEF Init, Safe
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Observe, vars
====
