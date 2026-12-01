---- MODULE IntegrationMenuMigration ----
\* models: ui/src/features/settings/store.ts
VARIABLES old, modern, restored
vars == <<old, modern, restored>>
Lists == {"none", "github", "other", "both"}
\* words: A saved setting can contain an old switch and optionally a newer list.
Init == /\ old \in BOOLEAN /\ modern \in Lists \cup {"absent"}
        /\ restored = "pending"
\* words: The newer list wins; otherwise the old hidden switch yields a singleton list.
Expected == IF modern # "absent" THEN modern ELSE IF old THEN "none" ELSE "github"
\* code: ui/src/features/settings/store.ts:137
\* words: A migrated list preserves the effective choice.
Restore == /\ restored' = Expected /\ UNCHANGED <<old, modern>>
\* code: ui/src/features/settings/store.ts:232
\* words: Saving the migrated selection retains the entire list.
Save == /\ restored \in Lists /\ modern' = restored
        /\ UNCHANGED <<old, restored>>
Next == Restore \/ Save
\* words: Migration preserves both GitHub visibility and any other modern choices.
Safety == /\ old \in BOOLEAN /\ modern \in Lists \cup {"absent"}
          /\ restored \in Lists \cup {"pending"}
          /\ (restored # "pending" => restored = Expected)
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, Lists, Expected
THEOREM StepSafety == Safety /\ Next => Safety'
<1>1. Safety /\ Restore => Safety'
  BY DEF Safety, Restore, Lists, Expected
<1>2. Safety /\ Save => Safety'
  BY DEF Safety, Save, Lists, Expected
<1> QED BY <1>1, <1>2 DEF Next
====
