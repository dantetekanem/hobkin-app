---- MODULE AnnualFileValidation ----
\* models: packages/hobkin/src/cli/schedules.mjs, packages/hobkin/src/cli/annual.mjs
EXTENDS TLC, TLAPS
VARIABLES saved, result
\* words: The disabled file stores one of two valid occasion lists.
ValidLists == {"Original", "Edited"}
Results == {"None", "Saved", "Rejected"}
vars == <<saved, result>>
\* words: The original valid file is loaded without an edit result.
Init == saved = "Original" /\ result = "None"
\* code: packages/hobkin/src/cli/schedules.mjs:180
\* words: Valid edits of the current definition replace the stored list.
Save == saved' \in ValidLists /\ result' = "Saved"
\* code: packages/hobkin/src/cli/schedules.mjs:168
\* words: Invalid or stale edits leave the file unchanged.
Reject == UNCHANGED saved /\ result' = "Rejected"
\* words: Only valid lists are stored and each edit has a known result.
TypeOK == saved \in ValidLists /\ result \in Results
\* words: The disabled file can accept or reject an edit.
Next == Save \/ Reject
Spec == Init /\ [][Next]_vars
\* words: The initial file is valid.
THEOREM InitialType == Init => TypeOK
BY DEF Init, TypeOK, ValidLists, Results
\* words: Every edit preserves the valid file invariant.
THEOREM StepType == TypeOK /\ Next => TypeOK'
BY DEF TypeOK, Next, Save, Reject, ValidLists, Results
\* words: Rejection preserves the stored list.
THEOREM RejectionPreserves == Reject => saved' = saved
BY DEF Reject
====
