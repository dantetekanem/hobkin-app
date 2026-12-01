---- MODULE ThemeRemoval ----
EXTENDS TLAPS
\* models: host/src/theme-history.ts
VARIABLES kept, worn, showing
\* words: Two distinct kept themes suffice to exercise removal of the current or another theme.
Ids == {1, 2}
\* words: Begin with two themes and no displayed custom theme.
Init == kept = Ids /\ worn = 0 /\ showing = FALSE
\* code: host/src/theme-history.ts:73
\* words: Observe a valid last worn theme and whether a custom theme is displayed.
Observe(w, s) == w \in kept \cup {0} /\ worn' = w /\ showing' = s /\ kept' = kept
\* code: host/src/theme-history.ts:95
\* words: Remove a kept theme only if it is not the one currently displayed, clearing its pointer if needed.
Forget(i) == i \in kept /\ ~(showing /\ worn = i) /\ kept' = kept \ {i} /\ worn' = (IF worn = i THEN 0 ELSE worn) /\ showing' = showing
\* words: Either observe a selection or remove a permitted theme.
Next == (\E w \in Ids \cup {0}, s \in BOOLEAN : Observe(w,s)) \/ (\E i \in Ids : Forget(i))
\* words: The last worn pointer always refers to a kept theme or nothing.
Safety == worn \in kept \cup {0}
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Ids
THEOREM StepSafety == Safety /\ Next => Safety'
BY SMT DEF Next, Safety, Observe, Forget, Ids
THEOREM ProtectShowing == \A i \in Ids : Forget(i) /\ showing /\ worn \in kept => worn \in kept' /\ worn' = worn
BY SMT DEF Forget, Ids
====
