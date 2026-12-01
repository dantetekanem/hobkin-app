---- MODULE IntegrationPageMigration ----
\* models: ui/src/app/location.ts
VARIABLES legacy, current, restored
vars == <<legacy, current, restored>>
\* words: Old and new saved page selections may coexist, but restoration has not happened yet.
Choices == {"absent", "issues-storefront", "pulls-other"}
Init == /\ legacy \in Choices /\ current \in Choices /\ restored = "pending"
\* words: An explicit modern page takes precedence over the legacy page.
Expected == IF current # "absent" THEN current ELSE legacy
\* code: ui/src/app/location.ts:110
\* words: Reading the saved location restores the selected page.
Restore == /\ restored' = Expected /\ UNCHANGED <<legacy, current>>
\* code: ui/src/app/location.ts:117
\* words: Saving a restored page in the modern shape preserves the restored selection.
Save == /\ restored # "pending" /\ current' = restored
        /\ UNCHANGED <<legacy, restored>>
Next == Restore \/ Save
\* words: Restoration preserves the chosen page, including after saving it again.
Safety == /\ legacy \in Choices /\ current \in Choices
          /\ restored \in Choices \cup {"pending"}
          /\ (restored # "pending" => restored = Expected)
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, Choices, Expected
THEOREM StepSafety == Safety /\ Next => Safety'
<1>1. Safety /\ Restore => Safety'
  BY DEF Safety, Restore, Choices, Expected
<1>2. Safety /\ Save => Safety'
  BY DEF Safety, Save, Choices, Expected
<1> QED BY <1>1, <1>2 DEF Next
====
