---- MODULE ResourceChoice ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/resource-policy.mjs
VARIABLES main, work, installed

\* words: One offered skill begins installed and unselected in both kinds.
Init == /\ main = FALSE
        /\ work = FALSE
        /\ installed = TRUE

\* code: packages/hobkin/src/cli/resource-policy.mjs:109
\* words: Selecting an installed skill for main leaves Work untouched.
ChooseMain == /\ installed
              /\ main' = TRUE
              /\ UNCHANGED <<work, installed>>

\* code: packages/hobkin/src/cli/resource-policy.mjs:109
\* words: Selecting an installed skill for Work leaves main untouched.
ChooseWork == /\ installed
              /\ work' = TRUE
              /\ UNCHANGED <<main, installed>>

\* code: packages/hobkin/src/cli/resource-policy.mjs:109
\* words: Removal remains possible even if the skill is missing.
RemoveWork == /\ work' = FALSE
              /\ UNCHANGED <<main, installed>>

\* code: packages/hobkin/src/cli/resource-policy.mjs:131
\* words: Catalog availability can change without changing stored choices.
CatalogChange == /\ installed' = ~installed
                 /\ UNCHANGED <<main, work>>

\* words: These are the modeled choices and catalog changes.
Next == ChooseMain \/ ChooseWork \/ RemoveWork \/ CatalogChange

\* words: The resolver loads only a selected installed skill.
LoadsMain == main /\ installed
\* words: Work independently resolves the same catalog.
LoadsWork == work /\ installed
\* words: Missing selections are retained but not loaded.
MissingWork == work /\ ~installed
\* words: Every loaded skill must be selected and present.
Safety == /\ (LoadsMain => main /\ installed)
          /\ (LoadsWork => work /\ installed)
          /\ (MissingWork => ~LoadsWork)

THEOREM InitiallySafe == Init => Safety
BY SMT DEF Init, Safety, LoadsMain, LoadsWork, MissingWork

THEOREM Preserved == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, ChooseMain, ChooseWork, RemoveWork, CatalogChange, LoadsMain, LoadsWork, MissingWork

THEOREM WorkSelectionIsolated == ChooseWork => main' = main
BY SMT DEF ChooseWork

THEOREM MainSelectionIsolated == ChooseMain => work' = work
BY SMT DEF ChooseMain

THEOREM MissingChoiceRetained == CatalogChange => work' = work
BY SMT DEF CatalogChange
====
